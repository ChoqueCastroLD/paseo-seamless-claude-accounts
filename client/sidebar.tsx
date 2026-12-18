import type { PluginSidebarItemProps } from "@getpaseo/plugin/client";
import { useRpc, useSettings } from "@getpaseo/plugin/client";
import { SidebarRow } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { Text } from "react-native";
import { listAccounts, preferences } from "../shared/contracts";
import { useStrings } from "./i18n";
import { ACCOUNTS_QUERY, POLL_MS, SCREEN_ID } from "./screen";
import { meterColor } from "./styles";

// The host row does not truncate; a long label squeezes out the icon.
const LABEL_MAX = 16;

function shorten(name: string): string {
  return name.length > LABEL_MAX ? `${name.slice(0, LABEL_MAX - 1)}…` : name;
}

export function AccountsItem({ currentScreen, openScreen, theme }: PluginSidebarItemProps) {
  const list = useRpc(listAccounts);
  const text = useStrings();
  const query = useQuery({
    queryKey: ACCOUNTS_QUERY,
    queryFn: () => list({ refresh: false }),
    refetchInterval: POLL_MS,
  });
  const mode = useSettings(preferences);
  const mixed =
    mode.status === "ready" && mode.values.autoSwitch && mode.values.autoContinue && mode.values.crossProvider;
  const active = mixed ? undefined : query.data?.accounts.find((account) => account.active);
  // Without a 5-hour window, the weekly one is what runs out.
  const usage = active?.usage ?? null;
  const reading = usage?.fiveHour ?? usage?.week ?? null;
  const used = reading === null ? null : reading.percent;
  const label = text.t(usage?.fiveHour == null ? "week" : "session");
  return (
    <SidebarRow
      icon="Users"
      label={active === undefined ? text.t("sidebar") : `Claude · ${shorten(active.id)}`}
      active={currentScreen?.screenId === SCREEN_ID}
      onPress={() => openScreen({ screenId: SCREEN_ID })}
      trailing={
        used === null ? undefined : (
          <Text
            accessibilityLabel={`${label} ${Math.floor(used)}%`}
            style={{ color: meterColor(theme.colors, used), fontSize: 11, fontWeight: "600" }}
          >
            {Math.floor(used)}%
          </Text>
        )
      }
    />
  );
}
