import type { PluginScreenProps } from "@getpaseo/plugin/client";
import { useRpc, useSettings } from "@getpaseo/plugin/client";
import { Icon, useToast } from "@getpaseo/plugin/client/react-native";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import {
  listAccounts,
  backends,
  preferences,
  reorderAccounts,
  switchAccount,
  type Account,
  type HistoryEntry,
} from "../shared/contracts";
import { useBackends } from "./route-picker";
import { AddDialog, KeyDialog, DeviceDialog } from "./setup";
import { CodexCard, Order } from "./usage";
import { accountRoute, configured, priority, profileName, metered } from "../shared/priority";
import { providerOf, type Provider } from "../shared/routes";
import { AccountCard } from "./account-card";
import { useNow } from "./clock";
import { LoginDialog, RemoveDialog, RenameDialog, WhereDialog } from "./dialogs";
import { useStrings, type Strings } from "./i18n";
import { peak } from "../shared/usage";
import { useStyles, type Styles } from "./styles";

export const ACCOUNTS_QUERY = ["seamless-claude-accounts", "list"] as const;
export const POLL_MS = 60_000;
export const SCREEN_ID = "accounts";
export const SETTINGS_ID = "preferences";

type Dialog =
  | { kind: "add" }
  | { kind: "codex"; id?: string }
  | { kind: "key"; provider: Provider; profile?: string; replace: boolean }
  | { kind: "login"; profile: string | null }
  | { kind: "rename"; id: string }
  | { kind: "remove"; id: string }
  | { kind: "where"; account: Account };

function AutoSwitchSummary({
  s,
  text,
  onPress,
  promoted,
}: {
  promoted: boolean;
  s: Styles;
  text: Strings;
  onPress(): void;
}) {
  const settings = useSettings(preferences);
  if (settings.status !== "ready") return null;
  const prefs = settings.values;
  const ordered = prefs.autoContinue && prefs.crossProvider;
  const summary = ordered ? (prefs.apiFallback ? (promoted ? "paidFirst" : "plansFirst") : "plansOnly") : "claudeOnly";
  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
      style={({ pressed }) => [s.card, { gap: 6 }, pressed ? { backgroundColor: s.colors.surface2 } : null]}
    >
      <View style={s.row}>
        <Icon
          name={prefs.autoSwitch ? "Zap" : "ZapOff"}
          size={16}
          color={prefs.autoSwitch ? s.colors.accent : s.colors.foregroundMuted}
        />
        <Text style={[s.body, s.fill, { fontWeight: "600" }]}>
          {prefs.autoSwitch ? text.t("autoOn") : text.t("autoOff")}
        </Text>
        <Icon name="ChevronRight" size={16} color={s.colors.foregroundMuted} />
      </View>
      {prefs.autoSwitch ? <Text style={summary === "paidFirst" ? s.warning : s.muted}>{text.t(summary)}</Text> : null}
    </Pressable>
  );
}

interface HistoryProps {
  entries: HistoryEntry[];
  nameOf(id: string): string;
  now: number;
  s: Styles;
  text: Strings;
}

function History({ entries, nameOf, now, s, text }: HistoryProps) {
  if (entries.length === 0) return null;
  const reason = {
    manual: text.t("reasonManual"),
    limit: text.t("reasonLimit"),
    threshold: text.t("reasonThreshold"),
    priority: text.t("reasonPriority"),
  };
  const describe = (entry: HistoryEntry) => {
    const line = text.t("historyEntry", { from: entry.from || "–", to: entry.to });
    if (entry.everywhere || entry.scopes.length === 0) return line;
    const projects = [...new Set(entry.scopes.map(nameOf))].sort();
    const shown =
      projects.length <= 2 ? projects.join(", ") : `${projects.slice(0, 2).join(", ")} +${projects.length - 2}`;
    return text.t("historyIn", { entry: line, project: shown });
  };

  return (
    <View style={{ gap: 4 }}>
      <Text style={s.sectionTitle}>{text.t("history")}</Text>
      <View style={[s.card, { gap: 0, paddingVertical: 4 }]}>
        {entries.map((entry, index) => (
          <View key={`${entry.at}-${index}`}>
            {index === 0 ? null : <View style={s.divider} />}
            <View style={s.historyRow}>
              <View style={s.grow}>
                <Text style={s.body} numberOfLines={1}>
                  {describe(entry)}
                </Text>
                <Text style={s.small}>
                  {[reason[entry.reason], entry.resumed > 0 ? text.plural("resumedChats", entry.resumed) : ""]
                    .filter((part) => part !== "")
                    .join(" · ")}
                </Text>
              </View>
              <Text style={s.small}>{text.relative(entry.at, now)}</Text>
            </View>
          </View>
        ))}
      </View>
    </View>
  );
}

export function AccountsScreen({
  theme,
  layout,
  openSettings,
}: PluginScreenProps & { openSettings(id: string): void }) {
  const s = useStyles(theme, layout.compact);
  const text = useStrings();
  const now = useNow();
  const toast = useToast();
  const client = useQueryClient();
  const list = useRpc(listAccounts);
  const readBackends = useRpc(backends);
  const backend = useBackends();
  const switchTo = useRpc(switchAccount);
  const reorder = useRpc(reorderAccounts);
  const [dialog, setDialog] = useState<Dialog | null>(null);

  const query = useQuery({
    queryKey: ACCOUNTS_QUERY,
    queryFn: () => list({ refresh: false }),
    refetchInterval: POLL_MS,
  });
  const refresh = useMutation({
    mutationFn: async () => {
      const [accounts, other] = await Promise.all([list({ refresh: true }), readBackends({ refresh: true })]);
      client.setQueryData(["seamless-claude-accounts", "backends"], other);
      void client.invalidateQueries({ queryKey: ["seamless-claude-accounts", "keys"] });
      return accounts;
    },
    onSuccess: (data) => client.setQueryData(ACCOUNTS_QUERY, data),
    onError: (error: unknown) => toast.error(text.error("io", String(error))),
  });
  const switching = useMutation({
    mutationFn: (account: Account) => switchTo({ id: account.id }),
    onSuccess: async (result) => {
      if (result.ok && result.placed) toast.show(text.t("nowUsing", { email: result.email }), { variant: "success" });
      else if (result.ok)
        toast.show(text.t("firstNotUsed", { email: result.email }), { variant: "warning", durationMs: 5_000 });
      else toast.error(text.error(result.error, result.detail));
      await client.invalidateQueries({ queryKey: ACCOUNTS_QUERY });
    },
    onError: (error: unknown) => toast.error(text.error("io", String(error))),
  });

  const move = useMutation({
    mutationFn: (ids: string[]) => reorder({ ids }),
    onMutate: (ids) => {
      const previous = client.getQueryData<Awaited<ReturnType<typeof list>>>(ACCOUNTS_QUERY);
      if (previous !== undefined) {
        const byId = new Map(previous.accounts.map((account) => [account.id, account]));
        const accounts = ids.flatMap((id, index) => {
          const account = byId.get(id);
          return account === undefined ? [] : [{ ...account, priority: index + 1 }];
        });
        client.setQueryData(ACCOUNTS_QUERY, { ...previous, accounts, order: ids });
      }
      return previous;
    },
    onError: (error: unknown, _ids, previous) => {
      if (previous !== undefined) client.setQueryData(ACCOUNTS_QUERY, previous);
      toast.error(text.error("io", String(error)));
    },
    onSettled: () => client.invalidateQueries({ queryKey: ACCOUNTS_QUERY }),
  });

  const close = () => setDialog(null);
  const done = () => {
    setDialog(null);
    void client.invalidateQueries({ queryKey: ["seamless-claude-accounts"] });
  };
  const accounts = query.data?.accounts ?? [];
  const projects = query.data?.projects ?? [];
  const projectNames = new Map(projects.map((project) => [project.id, project.name]));
  const workspaceProject = new Map((query.data?.workspaces ?? []).map((entry) => [entry.id, entry.projectId]));
  const nameOf = (id: string) => {
    const project = workspaceProject.get(id) ?? id;
    return projectNames.get(project) ?? project;
  };
  const connected = backend.data?.connected ?? false;
  const named = backend.data?.profiles ?? [];
  const order = priority(query.data?.order ?? [], [
    ...configured(
      accounts.map((a) => a.id),
      connected,
      backend.data?.keys ?? { claude: false, codex: false },
    ),
    ...named.map((p) => p.id),
  ]);
  const blocked = new Set(backend.data?.blocked ?? []);
  for (const account of accounts)
    if (account.exhaustedUntil || (peak(account.usage) ?? 0) >= 100) blocked.add(account.id);
  for (const plan of [...named, { id: "@codex", usage: backend.data?.codex }])
    if (plan.usage?.windows.some((w) => w.summary && w.percent >= 100)) blocked.add(plan.id);
  const plans = order.filter((id) => !metered(id));
  const manage = (id: string) =>
    setDialog({ kind: "key", provider: providerOf(accountRoute(id)), profile: profileName(id), replace: true });
  const shift = (id: string, by: -1 | 1) => {
    const ids = [...order];
    const from = ids.indexOf(id);
    const to = from + by;
    if (from === -1 || to < 0 || to >= ids.length) return;
    [ids[from], ids[to]] = [ids[to] ?? id, id];
    move.mutate(ids);
  };

  return (
    <ScrollView style={s.screen} contentContainerStyle={s.content} keyboardShouldPersistTaps="handled">
      <View style={s.header}>
        <View style={s.headerRow}>
          <Text style={s.title} numberOfLines={1}>
            {text.t("orderTitle")}
          </Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={text.t("refresh")}
            accessibilityState={{ busy: refresh.isPending }}
            disabled={refresh.isPending}
            onPress={() => refresh.mutate()}
            style={[layout.compact ? s.iconButton : s.secondary, refresh.isPending ? s.disabled : null]}
          >
            <Icon name="RefreshCw" size={16} color={s.colors.foreground} />
            {layout.compact ? null : <Text style={s.secondaryText}>{text.t("refresh")}</Text>}
          </Pressable>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={text.t("addAccount")}
            onPress={() => setDialog({ kind: "add" })}
            style={layout.compact ? [s.iconButton, { backgroundColor: s.colors.accent }] : s.primary}
          >
            <Icon name="UserPlus" size={16} color={s.colors.accentForeground} />
            {layout.compact ? null : <Text style={s.primaryText}>{text.t("addAccount")}</Text>}
          </Pressable>
        </View>
      </View>
      <AutoSwitchSummary
        promoted={order.some((id, i) => metered(id) && order.slice(i + 1).some((next) => !metered(next)))}
        s={s}
        text={text}
        onPress={() => openSettings(SETTINGS_ID)}
      />

      {query.isLoading ? <Text style={s.muted}>{text.t("loading")}</Text> : null}
      {backend.isError ? <Text style={s.warning}>{text.t("codexMissing")}</Text> : null}
      {query.isError ? <Text style={s.danger}>{text.t("loadFailed", { detail: String(query.error) })}</Text> : null}
      {query.isSuccess && backend.isSuccess && order.length === 0 ? (
        <Pressable onPress={() => setDialog({ kind: "add" })} accessibilityRole="button" style={s.card}>
          <Text style={s.muted}>{text.t("emptySetup")}</Text>
        </Pressable>
      ) : null}
      {order.length ? (
        <View style={{ gap: 4 }}>
          <Order
            ids={order}
            blocked={blocked}
            busy={move.isPending || backend.isLoading || query.isLoading}
            shift={shift}
            manage={manage}
            first={(id) => move.mutate([id, ...order.filter((other) => other !== id)])}
            s={s}
            text={text}
          />
        </View>
      ) : null}
      {plans.length ? <Text style={s.sectionTitle}>{text.t("usageTitle")}</Text> : null}
      {plans.map((id) => {
        if (accountRoute(id) === "codex") {
          const slot = named.find((p) => p.id === id);
          return (
            <CodexCard
              key={id}
              s={s}
              text={text}
              now={now}
              profile={profileName(id)}
              usage={slot ? slot.usage : backend.data?.codex}
              stale={slot ? slot.stale : !!backend.data?.stale}
              login={() => setDialog({ kind: "codex", id })}
            />
          );
        }
        const account = accounts.find((a) => a.id === id);
        return !account ? null : (
          <AccountCard
            key={account.id}
            account={{ ...account, priority: order.indexOf(id) + 1 }}
            count={order.length}
            nameOf={nameOf}
            busy={switching.isPending}
            now={now}
            s={s}
            text={text}
            actions={{
              onUse: (target) => switching.mutate(target),
              onMove: (target, by) => shift(target.id, by),
              onWhere: (target) => setDialog({ kind: "where", account: target }),
              onSignIn: (target) => setDialog({ kind: "login", profile: target.id }),
              onRename: (target) => setDialog({ kind: "rename", id: target.id }),
              onRemove: (target) => setDialog({ kind: "remove", id: target.id }),
            }}
          />
        );
      })}
      <History entries={query.data?.history ?? []} nameOf={nameOf} now={now} s={s} text={text} />

      {dialog?.kind === "add" ? (
        <AddDialog
          s={s}
          text={text}
          onClose={close}
          onPlan={(p) => setDialog(p === "codex" ? { kind: "codex" } : { kind: "login", profile: null })}
          onKey={(provider) => setDialog({ kind: "key", provider, replace: false })}
        />
      ) : null}
      {dialog?.kind === "key" ? (
        <KeyDialog
          s={s}
          text={text}
          onClose={close}
          onDone={done}
          provider={dialog.provider}
          profile={dialog.profile}
          replace={dialog.replace}
        />
      ) : null}
      {dialog?.kind === "codex" ? (
        <DeviceDialog
          s={s}
          text={text}
          onClose={close}
          onDone={done}
          profile={dialog.id ? profileName(dialog.id) : undefined}
          connected={!!dialog.id}
        />
      ) : null}

      {dialog?.kind === "login" ? (
        <LoginDialog profile={dialog.profile} onClose={close} onDone={done} s={s} text={text} />
      ) : null}
      {dialog?.kind === "rename" ? (
        <RenameDialog id={dialog.id} onClose={close} onDone={done} s={s} text={text} />
      ) : null}
      {dialog?.kind === "where" ? (
        <WhereDialog
          id={dialog.account.id}
          name={dialog.account.email || dialog.account.id}
          current={dialog.account.allowed}
          everywhere={dialog.account.everywhere}
          projects={projects}
          onClose={close}
          onDone={done}
          s={s}
          text={text}
        />
      ) : null}
      {dialog?.kind === "remove" ? (
        <RemoveDialog id={dialog.id} onClose={close} onDone={done} s={s} text={text} />
      ) : null}
    </ScrollView>
  );
}
