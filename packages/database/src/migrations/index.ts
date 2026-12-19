import type { Migration } from "../migrator.ts";
import { migration0021 } from "./0021-network-sharing.ts";
import { migration0022 } from "./0022-software-jobs.ts";
import { migration0023 } from "./0023-update-history.ts";
import { migration0001 } from "./0001-initial.ts";
import { migration0002 } from "./0002-desktop.ts";
import { migration0003 } from "./0003-docker.ts";
import { migration0004 } from "./0004-catalogs.ts";
import { migration0005 } from "./0005-managed-apps.ts";
import { migration0006 } from "./0006-app-details.ts";
import { migration0007 } from "./0007-integrations.ts";
import { migration0008 } from "./0008-notifications.ts";
import { migration0009 } from "./0009-update-jobs.ts";
import { migration0010 } from "./0010-scheduled-tasks.ts";
import { migration0011 } from "./0011-ai-agents.ts";
import { migration0012 } from "./0012-ai-local-models.ts";
import { migration0013 } from "./0013-ai-chat-lists.ts";
import { migration0014 } from "./0014-notification-channels.ts";
import { migration0015 } from "./0015-drive-accounts.ts";
import { migration0016 } from "./0016-desktop-apps.ts";
import { migration0017 } from "./0017-desktop-app-file-grant-instances.ts";
import { migration0018 } from "./0018-desktop-app-network.ts";
import { migration0019 } from "./0019-desktop-app-databases.ts";
import { migration0020 } from "./0020-desktop-app-ssh-keys.ts";

/** Ordered list of all EveryOS schema migrations. Append only. */
export const EVERYOS_MIGRATIONS: readonly Migration[] = [
  migration0001,
  migration0002,
  migration0003,
  migration0004,
  migration0005,
  migration0006,
  migration0007,
  migration0008,
  migration0009,
  migration0010,
  migration0011,
  migration0012,
  migration0013,
  migration0014,
  migration0015,
  migration0016,
  migration0017,
  migration0018,
  migration0019,
  migration0020,
  migration0021,
  migration0022,
  migration0023,
];
