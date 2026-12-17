import {
  useAgent,
  useComposer,
  type PluginComposerItemProps,
  useRpc,
  type PluginComposerPillItemProps,
  type PluginComposerPillPopoverProps,
} from "@getpaseo/plugin/client";
import { ComposerPill } from "@getpaseo/plugin/client/ui";
import { Icon, useToast } from "@getpaseo/plugin/client/react-native";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Pressable, Text, View, ScrollView } from "react-native";
import { backends, keyStatus, changeRoute, type CodexUsage } from "../shared/contracts";
import { billingKey, providerOf, providers, routeOf, routes, type Route } from "../shared/routes";
import { type Strings, useStrings } from "./i18n";
import { useStyles, type Styles } from "./styles";
import { Meter } from "./account-card";

function useBackends() {
  const read = useRpc(backends);
  return useQuery({
    queryKey: ["seamless-claude-accounts", "backends"],
    queryFn: () => read({ refresh: false }),
    staleTime: 15000,
    refetchInterval: 60000,
  });
}

function name(route: Route) {
  return providerOf(route) === "codex" ? "Codex" : "Claude";
}
function label(route: Route, text: Strings) {
  return name(route) + " · " + text.t(providerOf(route) === route ? "subscription" : "apiKey");
}

// A draft has no agent ID yet. Store the billing choice with the draft so
// even the first prompt uses the selected credentials.
export function DraftAccount(props: PluginComposerItemProps) {
  const composer = useComposer();
  if (composer.context === "agent" || (composer.agent.provider !== "claude" && composer.agent.provider !== "codex"))
    return null;
  return <DraftToggle {...props} />;
}

function DraftToggle({ theme, layout }: PluginComposerItemProps) {
  const composer = useComposer();
  const { provider, metadata } = composer.agent;
  const text = useStrings();
  const toast = useToast();
  const read = useRpc(keyStatus);
  const keys = useQuery({
    queryKey: ["seamless-claude-accounts", "keys"],
    queryFn: () => read({}),
    staleTime: 15000,
    refetchInterval: 60000,
  });
  const s = useStyles(theme, layout.compact);
  const [saving, setSaving] = useState(false);
  if (provider !== "claude" && provider !== "codex") return null;
  const enabled = metadata[billingKey] === provider;
  if (!enabled && !keys.data?.[provider]) return null;
  async function toggle() {
    setSaving(true);
    try {
      await composer.setMetadata({ [billingKey]: enabled ? null : provider });
    } catch {
      toast.error(text.t("failed"));
    } finally {
      setSaving(false);
    }
  }
  return (
    <Pressable
      accessibilityRole="checkbox"
      accessibilityLabel={text.t("useApi", { name: name(provider) })}
      accessibilityState={{ checked: enabled, disabled: saving }}
      disabled={saving}
      onPress={() => void toggle()}
      style={[s.wrapRow, { minHeight: layout.compact ? 44 : 32 }]}
    >
      <Icon
        name={enabled ? "SquareCheckBig" : "Square"}
        size={16}
        color={enabled ? s.colors.accent : s.colors.foregroundMuted}
      />
      <Text style={s.muted}>{text.t("useApi", { name: name(provider) })}</Text>
    </Pressable>
  );
}

export function ChatAccount({ agentId, openPopover }: PluginComposerPillItemProps) {
  const route = useAgent(agentId, routeOf);
  const text = useStrings();
  if (!route) return null;
  return (
    <ComposerPill
      icon="ArrowLeftRight"
      label={name(route) + " · " + (route === providerOf(route) ? text.t("plan") : "API")}
      title={text.t("chooseBilling")}
      onPress={() => openPopover(Picker)}
    />
  );
}

function Picker({ theme, layout, agentId, close, openScreen }: PluginComposerPillPopoverProps) {
  const agent = useAgent(agentId);
  const current = agent && routeOf(agent);
  const s = useStyles(theme, layout.compact);
  const text = useStrings();
  const keys = useRpc(keyStatus);
  const query = useQuery({ queryKey: ["seamless-claude-accounts", "keys"], queryFn: () => keys({}) });
  const change = useRpc(changeRoute);
  const toast = useToast();
  const [selected, setSelected] = useState<Route | null>(null);
  const [saving, setSaving] = useState(false);
  if (!current) return <Text style={s.muted}>{text.t("unsupported")}</Text>;
  const from = current;
  const cross = selected !== null && providerOf(selected) !== providerOf(from);
  const busy =
    agent?.status === "running" ||
    agent?.status === "initializing" ||
    agent?.attentionReason === "permission" ||
    !!agent?.backgroundWork.count;
  const ready = (route: Route) => route === providerOf(route) || query.data?.[providerOf(route)] === true;
  async function apply(to: Route) {
    setSaving(true);
    try {
      const { status } = await change({ agentId, from, to });
      if (status === "ok") close();
      else toast.error(text.t(status));
    } catch {
      toast.error(text.t("failed"));
    } finally {
      setSaving(false);
    }
  }
  return (
    <ScrollView contentContainerStyle={{ padding: 14, gap: 10 }} style={{ maxHeight: layout.compact ? 480 : 440 }}>
      {!layout.compact && <Text style={s.body}>{text.t("chooseBilling")}</Text>}
      {routes.map((route) => {
        const chosen = (selected ?? from) === route;
        const disabled = saving || !ready(route);
        return (
          <Pressable
            key={route}
            accessibilityRole="radio"
            accessibilityState={{ checked: chosen, disabled }}
            disabled={disabled}
            onPress={() => setSelected(route)}
            style={({ pressed }) => [s.row, { minHeight: 44 }, disabled || pressed ? s.disabled : null]}
          >
            <Icon
              name={chosen ? "CircleDot" : "Circle"}
              size={18}
              color={chosen ? s.colors.accent : s.colors.foregroundMuted}
            />
            <Text style={[s.body, s.fill]}>{label(route, text)}</Text>
            {route === from ? (
              <Text style={s.small}>{text.t("active")}</Text>
            ) : !ready(route) && query.data ? (
              <Text style={s.small}>{text.t("missing")}</Text>
            ) : null}
          </Pressable>
        );
      })}
      {busy ? (
        <Text style={s.warning}>{text.t("busy")}</Text>
      ) : selected && selected !== from ? (
        <>
          <Text style={s.muted}>{text.t(cross ? "crossHint" : "reloadHint")}</Text>
          {selected !== providerOf(selected) ? <Text style={s.muted}>{text.t("paid")}</Text> : null}
          <Pressable
            accessibilityRole="button"
            disabled={saving || !ready(selected)}
            style={[s.primary, saving ? s.disabled : null]}
            onPress={() => void apply(selected)}
          >
            <Text style={s.primaryText}>{text.t(saving ? "switching" : cross ? "handoff" : "switchBilling")}</Text>
          </Pressable>
        </>
      ) : null}
      <Pressable
        accessibilityRole="button"
        style={s.secondary}
        disabled={saving}
        onPress={() => {
          close();
          openScreen({ screenId: "accounts" });
        }}
      >
        <Text style={s.secondaryText}>{text.t("usageKeys")}</Text>
      </Pressable>
    </ScrollView>
  );
}

function balanceText(b: CodexUsage["balances"][number], text: Strings) {
  const format = (n: number) => (b.unit === "usd" ? "$" + n : b.unit === "credits" ? String(n) : n + " " + b.unit);
  return [
    b.used !== null && text.t("spent", { amount: format(b.used) }),
    b.limit !== null && text.t("cap", { amount: format(b.limit) }),
    b.remaining !== null && text.t("left", { amount: format(b.remaining) }),
  ]
    .filter(Boolean)
    .join(" · ");
}

export function MoreAccounts({ s, text, now }: { s: Styles; text: Strings; now: number }) {
  const query = useBackends();
  const usage = query.data?.codex;
  const [help, setHelp] = useState(false);
  return (
    <>
      <View style={s.card}>
        <Text style={s.email}>Codex{usage?.plan ? " · " + usage.plan : ""}</Text>
        {!usage ? (
          <Text style={s.muted}>{text.t(query.isLoading ? "loading" : "codexMissing")}</Text>
        ) : (
          <>
            <View style={[s.meters, { flexWrap: "wrap" }]}>
              {usage.windows.map((window, i) => (
                <View key={i} style={{ minWidth: 130, flexGrow: 1 }}>
                  <Meter label={window.label} reading={window} now={now} s={s} text={text} />
                </View>
              ))}
            </View>
            {usage.balances.map((b, i) => (
              <View key={i} style={{ gap: 4 }}>
                <Text style={s.meterLabel}>{b.label}</Text>
                <Text style={s.muted}>{balanceText(b, text)}</Text>
              </View>
            ))}
            <Text style={query.data?.stale ? s.warning : s.small}>
              {text.t("readingAge", { time: text.relative(usage.fetchedAt, now) })}
            </Text>
          </>
        )}
      </View>
      <View style={s.card}>
        <Text style={s.email}>{text.t("apiKeys")}</Text>
        {providers.map((p) => (
          <View key={p} style={s.row}>
            <Text style={[s.body, s.fill]}>{name(p)}</Text>
            <Text style={s.muted}>{query.data ? text.t(query.data.keys[p] ? "configured" : "missing") : "… "}</Text>
          </View>
        ))}
        <Text style={s.muted}>{text.t("paid")}</Text>
        <Pressable
          style={s.secondary}
          accessibilityRole="button"
          accessibilityState={{ expanded: help }}
          onPress={() => setHelp(!help)}
        >
          <Text style={s.secondaryText}>{text.t("addKey")}</Text>
        </Pressable>
        {help ? (
          <>
            <Text style={s.muted}>{text.t("addKeyHint")}</Text>
            <Text selectable style={s.body}>
              node scripts/add-key.ts claude
            </Text>
            <Text selectable style={s.body}>
              node scripts/add-key.ts codex
            </Text>
          </>
        ) : null}
      </View>
    </>
  );
}
