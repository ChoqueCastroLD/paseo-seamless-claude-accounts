import {
  useAgent,
  useComposer,
  type PluginComposerItemProps,
  useRpc,
  useSettings,
  type PluginComposerPillItemProps,
  type PluginComposerPillPopoverProps,
} from "@getpaseo/plugin/client";
import { ComposerPill } from "@getpaseo/plugin/client/ui";
import { Icon, Modal, useToast } from "@getpaseo/plugin/client/react-native";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Pressable, Text, ScrollView } from "react-native";
import { backends, keyStatus, changeRoute, preferences } from "../shared/contracts";
import { accountOf, accountRoute, profileKey, profileName, codexPlan, metered } from "../shared/priority";
import { billingKey, providerOf, priorityKey, routeOf, type Route } from "../shared/routes";
import { type Strings, useStrings } from "./i18n";
import { useStyles } from "./styles";

export function useBackends() {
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
  const settings = useSettings(preferences);
  const auto =
    settings.status === "ready" &&
    settings.values.autoSwitch &&
    settings.values.autoContinue &&
    settings.values.crossProvider;
  const ordered = auto && metadata[priorityKey] !== false && !metadata[billingKey] && !metadata[profileKey];
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (ordered && metadata[priorityKey] === undefined) {
      void composer.setMetadata({ [priorityKey]: true }).catch(() => undefined);
    }
  }, [ordered, composer, metadata]);
  if (provider !== "claude" && provider !== "codex") return null;
  const current = ordered ? "auto" : (accountOf({ provider, metadata }) ?? "claude");
  const options = [
    ...new Set([
      ...(auto ? ["auto"] : []),
      provider === "claude" ? "claude" : codexPlan,
      ...(keys.data?.ids ?? []).filter((id) => providerOf(accountRoute(id)) === provider),
      current,
    ]),
  ];
  if (options.length === 1) return null;
  const title = (id: string) => (id === "auto" ? text.t("draftPriority") : accountLabel(id, text));
  async function choose(id: string) {
    setSaving(true);
    try {
      await composer.setMetadata({
        [priorityKey]: id === "auto",
        [billingKey]: metered(id) ? provider : null,
        [profileKey]: profileName(id) ? id : null,
      });
      setOpen(false);
    } catch {
      toast.error(text.t("failed"));
    } finally {
      setSaving(false);
    }
  }
  return (
    <>
      <Pressable
        accessibilityRole="button"
        onPress={() => setOpen(true)}
        style={[s.wrapRow, { minHeight: layout.compact ? 44 : 32 }]}
      >
        <Icon name="ArrowLeftRight" size={15} color={s.colors.foregroundMuted} />
        <Text style={s.muted}>{title(current)}</Text>
        <Icon name="ChevronDown" size={14} color={s.colors.foregroundMuted} />
      </Pressable>
      {open ? (
        <Modal title={text.t("chooseBilling")} open onOpenChange={setOpen}>
          <Modal.Content>
            {options.map((id) => (
              <Pressable
                key={id}
                accessibilityRole="radio"
                accessibilityState={{ checked: id === current }}
                disabled={saving}
                onPress={() => void choose(id)}
                style={[s.row, { minHeight: 44 }]}
              >
                <Icon
                  name={id === current ? "CircleDot" : "Circle"}
                  size={18}
                  color={id === current ? s.colors.accent : s.colors.foregroundMuted}
                />
                <Text style={[s.body, s.fill]}>{title(id)}</Text>
              </Pressable>
            ))}
            {options.some(metered) ? <Text style={s.muted}>{text.t("paid")}</Text> : null}
          </Modal.Content>
        </Modal>
      ) : null}
    </>
  );
}
function accountLabel(id: string, text: Strings) {
  const profile = profileName(id);
  return label(accountRoute(id), text) + (profile ? " · " + profile : "");
}
export function ChatAccount({ agentId, openPopover }: PluginComposerPillItemProps) {
  const route = useAgent(agentId, routeOf);
  const account = useAgent(agentId, accountOf);
  const profile = profileName(account ?? "");
  const text = useStrings();
  if (!route) return null;
  return (
    <ComposerPill
      icon="ArrowLeftRight"
      label={
        name(route) + " · " + (route === providerOf(route) ? text.t("plan") : "API") + (profile ? " · " + profile : "")
      }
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
  const [selected, setSelected] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  if (!current) return <Text style={s.muted}>{text.t("unsupported")}</Text>;
  const from = current;
  const currentId = (agent && accountOf(agent)) || "claude";
  const ids = [...new Set(["claude", ...(query.data?.ids ?? []), currentId])];
  const cross = selected !== null && providerOf(accountRoute(selected)) !== providerOf(from);
  const busy =
    agent?.status === "running" ||
    agent?.status === "initializing" ||
    agent?.attentionReason === "permission" ||
    !!agent?.backgroundWork.count;
  async function apply(id: string) {
    setSaving(true);
    try {
      const { status } = await change({
        agentId,
        from,
        to: accountRoute(id),
        fromProfile: profileName(currentId),
        toProfile: profileName(id),
      });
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
      {ids.map((route) => {
        const chosen = (selected ?? currentId) === route;
        const disabled = saving;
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
            <Text style={[s.body, s.fill]}>{accountLabel(route, text)}</Text>
            {route === currentId ? <Text style={s.small}>{text.t("active")}</Text> : null}
          </Pressable>
        );
      })}
      {busy ? (
        <Text style={s.warning}>{text.t("busy")}</Text>
      ) : selected && selected !== currentId ? (
        <>
          <Text style={s.muted}>{text.t(cross ? "crossHint" : "reloadHint")}</Text>
          {metered(selected) ? <Text style={s.muted}>{text.t("paid")}</Text> : null}
          <Pressable
            accessibilityRole="button"
            disabled={saving || !ids.includes(selected)}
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
