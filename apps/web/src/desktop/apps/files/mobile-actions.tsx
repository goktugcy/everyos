import { Ellipsis } from "lucide-react";
import { useEffect, useRef, type PointerEvent } from "react";
import { useTranslation } from "react-i18next";
import { Dialog } from "../../../components/ui/dialog.tsx";
import { cn } from "../../../lib/cn.ts";
import { usePermissions } from "../../../stores/session-store.ts";
import { requestConfirm } from "../../menus/confirm.tsx";
import { filterMenu, type MenuEntry } from "../../menus/menu-model.ts";

export function useFileLongPress() {
  const press = useRef<{ id: number; x: number; y: number; timer: number } | null>(null);
  const suppressClick = useRef(false);
  const cancel = () => {
    window.clearTimeout(press.current?.timer);
    press.current = null;
  };
  useEffect(() => cancel, []);

  return {
    start(event: PointerEvent, open: () => void) {
      cancel();
      suppressClick.current = false;
      if (!event.isPrimary || event.pointerType === "mouse" || event.button !== 0) return;
      if ((event.target as Element).closest("button, input")) return;
      const { pointerId: id, clientX: x, clientY: y } = event;
      press.current = {
        id,
        x,
        y,
        timer: window.setTimeout(() => {
          suppressClick.current = true;
          open();
        }, 450),
      };
    },
    move(this: void, event: PointerEvent) {
      const active = press.current;
      if (
        active?.id === event.pointerId &&
        Math.hypot(event.clientX - active.x, event.clientY - active.y) > 10
      ) {
        suppressClick.current = true;
        cancel();
      }
    },
    cancel,
    consumeClick() {
      const consumed = suppressClick.current;
      suppressClick.current = false;
      return consumed;
    },
  };
}

export function FileActionsButton({
  name,
  onClick,
  className,
}: {
  name: string;
  onClick: (trigger: HTMLButtonElement) => void;
  className?: string;
}) {
  const { t } = useTranslation();
  return (
    <button
      type="button"
      aria-label={t("files.menu.actionsFor", { name })}
      aria-haspopup="dialog"
      className={cn(
        "grid size-11 shrink-0 place-items-center rounded-everyos-sm text-fg-muted outline-none active:bg-hover/15 focus-visible:ring-2 focus-visible:ring-accent",
        className,
      )}
      onClick={(event) => {
        event.stopPropagation();
        onClick(event.currentTarget);
      }}
    >
      <Ellipsis className="size-5" aria-hidden />
    </button>
  );
}

export function FileActionsSheet({
  name,
  entries,
  onClose,
  onDismissFocus,
}: {
  name: string | undefined;
  entries: MenuEntry[];
  onClose: () => void;
  onDismissFocus: () => void;
}) {
  const permissions = usePermissions();
  const selectedAction = useRef(false);
  return (
    <Dialog
      open={name !== undefined}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={<span className="line-clamp-2 break-all">{name}</span>}
      className="file-actions-sheet"
      onCloseAutoFocus={(event) => {
        event.preventDefault();
        if (!selectedAction.current) onDismissFocus();
        selectedAction.current = false;
      }}
    >
      {filterMenu(entries, permissions).map((entry) =>
        entry.kind === "separator" ? (
          <hr key={entry.id} className="my-1 border-line" />
        ) : entry.kind === "item" ? (
          <button
            key={entry.id}
            type="button"
            disabled={entry.disabled}
            className={cn(
              "flex min-h-11 w-full items-center gap-3 rounded-everyos-sm px-2 text-left text-sm outline-none active:bg-hover/15 focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-45 [&>svg]:size-4 [&>svg]:shrink-0",
              entry.danger && "text-danger",
            )}
            onClick={() => {
              selectedAction.current = true;
              onClose();
              if (entry.confirm) {
                void requestConfirm(entry.confirm).then((ok) => {
                  if (ok) entry.onSelect();
                });
              } else entry.onSelect();
            }}
          >
            {entry.icon}
            {entry.label}
          </button>
        ) : null,
      )}
    </Dialog>
  );
}
