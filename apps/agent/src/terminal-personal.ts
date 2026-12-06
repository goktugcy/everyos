/**
 * Project the current user's API-owned files into a private Linux PTY.
 * Runs before the relay drops credentials, with no process inheriting a privileged shell.
 */
export const PERSONAL_TERMINAL_SETUP = String.raw`
    import ctypes, pwd, tempfile, traceback

    libc = ctypes.CDLL(None, use_errno=True)
    CLONE_NEWUSER, CLONE_NEWNS = 0x10000000, 0x00020000
    AT_FDCWD, AT_EMPTY_PATH = -100, 0x1000
    OPEN_TREE_CLONE, MOVE_MOUNT_F_EMPTY_PATH = 1, 4
    MS_REC, MS_PRIVATE = 16384, 262144

    def checked(result):
        if result == -1:
            errno = ctypes.get_errno()
            raise OSError(errno, os.strerror(errno))
        return result

    def user_namespace(uid_map, gid_map):
        ready_read, ready_write = os.pipe()
        hold_read, hold_write = os.pipe()
        child = os.fork()
        if child == 0:
            try:
                os.close(ready_read)
                os.close(hold_write)
                checked(libc.unshare(CLONE_NEWUSER))
                os.write(ready_write, b"1")
                os.read(hold_read, 1)
            finally:
                os._exit(0)
        os.close(ready_write)
        os.close(hold_read)
        try:
            if os.read(ready_read, 1) != b"1":
                raise OSError("Cannot create user namespace")
            for name, mapping in (("uid_map", uid_map), ("gid_map", gid_map)):
                with open(f"/proc/{child}/{name}", "w", encoding="ascii") as mapping_file:
                    mapping_file.write(mapping)
            return os.open(f"/proc/{child}/ns/user", os.O_RDONLY | os.O_CLOEXEC)
        finally:
            os.close(ready_read)
            os.close(hold_write)
            os.waitpid(child, 0)

    class MountAttr(ctypes.Structure):
        _fields_ = [(name, ctypes.c_uint64) for name in ("set", "clear", "propagation", "userns")]

    class CapabilityHeader(ctypes.Structure):
        _fields_ = [("version", ctypes.c_uint32), ("pid", ctypes.c_int)]

    class CapabilityData(ctypes.Structure):
        _fields_ = [(name, ctypes.c_uint32) for name in ("effective", "permitted", "inheritable")]

    def open_personal_directory(options):
        checked(libc.unshare(CLONE_NEWNS))
        checked(libc.mount(None, b"/", None, MS_REC | MS_PRIVATE, None))
        # open_tree requires the source descriptor to belong to the current mount namespace.
        flags = os.O_PATH | os.O_DIRECTORY | os.O_NOFOLLOW | os.O_CLOEXEC
        homes = os.open(options["homes"], flags)
        try:
            home = os.open(options["userId"], flags, dir_fd=homes)
        finally:
            os.close(homes)
        try:
            owner = os.fstat(home)
            service_uid = pwd.getpwnam("everyos").pw_uid
            if service_uid == 0 or owner.st_uid != service_uid:
                raise OSError("Personal storage has an unexpected owner")
            target = tempfile.mkdtemp(prefix="everyos-files-")
            mapping = user_namespace(f'{owner.st_uid} {cfg["uid"]} 1\n', f'{owner.st_gid} {cfg["gid"]} 1\n')
            try:
                # open_tree, move_mount and mount_setattr have the same numbers on amd64 and arm64.
                tree = checked(libc.syscall(428, home, b"", AT_EMPTY_PATH | OPEN_TREE_CLONE | os.O_CLOEXEC))
                try:
                    # IDMAP | NOSUID | NODEV restricts the mapping to this personal mount.
                    attrs = MountAttr(0x00100006, 0, 0, mapping)
                    checked(libc.syscall(442, tree, b"", AT_EMPTY_PATH, ctypes.byref(attrs), ctypes.sizeof(attrs)))
                    checked(libc.syscall(429, tree, b"", AT_FDCWD, os.fsencode(target), MOVE_MOUNT_F_EMPTY_PATH))
                finally:
                    os.close(tree)
            finally:
                os.close(mapping)
        finally:
            os.close(home)

        uid, gid = cfg["uid"], cfg["gid"]
        if uid <= 0:
            raise OSError("A regular Linux account is required")
        groups = sorted(set(os.getgrouplist(cfg["user"], gid)))
        group_map = "".join(f"{group} {group} 1\n" for group in groups)
        # A root-owned user namespace prevents another process with the same host UID
        # from entering this mount through /proc/<pid>/root. Host UID 0 is never mapped.
        namespace = user_namespace(f"{uid} {uid} 1\n", group_map)
        try:
            checked(libc.setns(namespace, CLONE_NEWUSER))
        finally:
            os.close(namespace)
        os.setgroups(groups)
        os.setresgid(gid, gid, gid)
        os.setresuid(uid, uid, uid)
        checked(libc.capset(ctypes.byref(CapabilityHeader(0x20080522, 0)), (CapabilityData * 2)()))
        checked(libc.prctl(38, 1, 0, 0, 0)) # PR_SET_NO_NEW_PRIVS
        directory = os.path.realpath(os.path.join(target, options["path"]))
        if os.path.commonpath((target, directory)) != target:
            raise OSError("Directory is outside personal storage")
        return directory

    try:
        cfg["directory"] = open_personal_directory(cfg["personal"])
    except OSError as error:
        frames = traceback.extract_tb(error.__traceback__)
        frames = [frame.lineno for frame in frames]
        print(f"Personal terminal workspace setup failed (errno {error.errno}; relay lines {frames})", file=sys.stderr, flush=True)
        sys.exit(125)
    except (KeyError, ValueError):
        sys.exit(125)
`;
