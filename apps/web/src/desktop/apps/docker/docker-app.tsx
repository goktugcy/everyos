import type { DockerStatus } from "@everyos/shared";
import { Tabs } from "radix-ui";
import { useTranslation } from "react-i18next";
import { Alert } from "../../../components/ui/alert.tsx";
import { TabsList } from "../../../components/ui/tabs-list.tsx";
import { useLiveDocker, useLiveDockerSubscription } from "../../../features/docker/live-docker.ts";
import { useApiResource } from "../../../features/system/use-api-resource.ts";
import { useHasPermission } from "../../../stores/session-store.ts";
import { useAppStateField } from "../app-context.ts";
import { ResourceError, SimulatedBadge } from "../system/parts.tsx";
import { ContainersTab } from "./containers-tab.tsx";
import { ProjectsTab } from "./projects-tab.tsx";
import { RecoveryTab } from "./recovery-tab.tsx";
import { ImagesTab, NetworksTab, VolumesTab } from "./resources-tabs.tsx";

const TABS = ["containers", "projects", "images", "volumes", "networks", "recovery"] as const;

/** Docker inventory, management and recovery. */
export default function DockerApp() {
  const { t } = useTranslation();
  const canBackUp = useHasPermission("backups:manage");
  const tabs = TABS.filter((id) => id !== "recovery" || canBackUp);
  const [tab, setTab] = useAppStateField("tab", tabs, "containers");
  useLiveDockerSubscription();
  const revision = useLiveDocker((state) => state.revision);
  const status = useApiResource<DockerStatus>("/docker", 60_000);
  const docker = status.data;

  return (
    <Tabs.Root
      value={tab}
      onValueChange={(value) => setTab(value as (typeof TABS)[number])}
      className="flex h-full min-h-0 flex-col"
    >
      <div className="flex shrink-0 flex-wrap items-end justify-between gap-x-3 border-b border-line px-3 pt-2">
        <TabsList
          aria-label={t("apps.docker")}
          className="flex min-w-0 max-w-full flex-wrap gap-x-1"
        >
          {tabs.map((id) => (
            <Tabs.Trigger
              key={id}
              value={id}
              className="pointer-coarse:min-h-11 whitespace-nowrap rounded-t-everyos-sm border-b-2 border-transparent px-3 py-2 text-sm text-fg-muted outline-none hover:text-fg focus-visible:ring-2 focus-visible:ring-accent data-[state=active]:border-accent data-[state=active]:font-semibold data-[state=active]:text-fg"
            >
              {id === "recovery" ? t("dockerRecovery.title") : t(`docker.tabs.${id}`)}
            </Tabs.Trigger>
          ))}
        </TabsList>
        {docker ? (
          <span className="flex items-center gap-2 pb-2 text-xs text-fg-subtle">
            {t("docker.versionLine", {
              version: docker.version ?? "—",
              api: docker.apiVersion ?? "—",
            })}{" "}
            ·{" "}
            {docker.compose.available
              ? t("docker.composeLine", { version: docker.compose.version ?? "—" })
              : t("docker.noCompose")}
            <SimulatedBadge source={docker.source} />
          </span>
        ) : null}
      </div>
      <div className="px-3 empty:hidden">
        <ResourceError error={status.error} />
      </div>
      {docker && !docker.status.available ? (
        <Alert tone="warning" className="m-3">
          {t(`system.reasons.${docker.status.reason ?? "not-detected"}`)}
        </Alert>
      ) : null}
      {tabs.map((id) => (
        <Tabs.Content
          key={id}
          value={id}
          className="@container min-h-0 flex-1 overflow-y-auto outline-none"
        >
          {id === "recovery" ? <RecoveryTab refreshKey={revision} /> : null}
          {docker?.status.available !== false ? (
            <>
              {id === "containers" ? <ContainersTab refreshKey={revision} /> : null}
              {id === "projects" ? <ProjectsTab refreshKey={revision} /> : null}
              {id === "images" ? <ImagesTab refreshKey={revision} /> : null}
              {id === "volumes" ? <VolumesTab refreshKey={revision} /> : null}
              {id === "networks" ? <NetworksTab refreshKey={revision} /> : null}
            </>
          ) : null}
        </Tabs.Content>
      ))}
    </Tabs.Root>
  );
}
