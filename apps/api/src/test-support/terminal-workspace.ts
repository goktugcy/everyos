import assert from "node:assert/strict";
import { createInterface } from "node:readline";

import { type TerminalServerMessage } from "@everyos/shared";
import { WebSocket } from "ws";

const origin = "http://127.0.0.1:7470";
const input = createInterface({ input: process.stdin });
const lines = input[Symbol.asyncIterator]();
const handshake = await lines.next();
assert(!handshake.done, "Missing terminal handshake");
const { cookie, folder, uid } = JSON.parse(handshake.value) as {
  cookie: string;
  folder: string;
  uid: number;
};
const url = new URL(origin.replace("http:", "ws:") + "/api/terminal/ws");
url.searchParams.set("root", "home");
url.searchParams.set("path", folder);
const socket = new WebSocket(url, { headers: { origin, cookie } });

try {
  const result = await new Promise<{ cwd: string; pid: number }>((resolve, reject) => {
    let output = "";
    const timer = setTimeout(() => reject(new Error("Workspace terminal timed out")), 15_000);
    socket.once("error", reject);
    socket.once("close", (code) => {
      clearTimeout(timer);
      reject(new Error(`Workspace terminal closed with code ${code}`));
    });
    socket.on("message", (frame, binary) => {
      assert(Buffer.isBuffer(frame));
      if (!binary) {
        const message = JSON.parse(frame.toString()) as TerminalServerMessage;
        if (message.type === "ready") {
          assert.equal(message.account, "sdk-qualification");
          socket.send(
            Buffer.from(
              "printf 'WORKSPACE_CWD=%s\\n' \"$PWD\"; " +
                "printf 'WORKSPACE_PID=%s\\n' \"$$\"; " +
                "printf 'WORKSPACE_UID=%s\\n' \"$(id -u)\"; " +
                "cat workspace-in.txt; " +
                "printf 'written by the linked account\\n' > workspace-out.txt; " +
                "printf 'WORKSPACE_%s\\n' READY\n",
            ),
          );
        } else if (message.type === "exit") {
          clearTimeout(timer);
          reject(new Error(`Workspace terminal could not start: ${message.reason}`));
        }
        return;
      }
      output += frame.toString();
      if (!/^WORKSPACE_READY\r?$/m.test(output)) return;
      clearTimeout(timer);
      const cwd = /^WORKSPACE_CWD=([^\r\n]+)\r?$/m.exec(output)?.[1];
      const pid = Number(/^WORKSPACE_PID=(\d+)\r?$/m.exec(output)?.[1]);
      assert(cwd && (folder === "" || cwd.endsWith("/" + folder)));
      assert(Number.isSafeInteger(pid) && pid > 1);
      assert.equal(Number(/^WORKSPACE_UID=(\d+)\r?$/m.exec(output)?.[1]), uid);
      assert.match(output, /^written by the EveryOS service\r?$/m);
      resolve({ cwd, pid });
    });
  });
  process.stdout.write(JSON.stringify(result) + "\n");
  // The qualification harness verifies process isolation while this PTY is still running.
  await lines.next();
} finally {
  input.close();
  socket.close(4000);
}
