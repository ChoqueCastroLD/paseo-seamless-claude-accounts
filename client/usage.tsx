import { Icon } from "@getpaseo/plugin/client/react-native";
import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import { balanceAmount, individualBalance } from "../shared/balances";
import { accountRoute, codexPlan, profileName, metered } from "../shared/priority";
import { providerOf } from "../shared/routes";
import type { CodexUsage } from "../shared/contracts";
import { Meter, Details } from "./account-card";
import type { Strings } from "./i18n";
import type { Styles } from "./styles";
import { providerName } from "./setup";

interface Props {
  s: Styles;
  text: Strings;
}

export function CodexCard({
  s,
  text,
  now,
  profile,
  usage,
  stale,
  login,
}: Props & { now: number; profile?: string; usage?: CodexUsage | null; stale: boolean; login(): void }) {
  const [details, setDetails] = useState(false);
  const balance = usage?.balances.some((b) => individualBalance(b) && b.remaining !== null);
  const windows = usage?.windows.filter(
    (w) => details || w.percent >= 100 || (w.summary && (!balance || w.id !== "individual_limit")),
  );
  return (
    <View style={s.card}>
      <View style={s.row}>
        <Text style={[s.email, s.fill]}>
          Codex{profile ? " · " + profile : ""}
          {usage?.plan && (!profile || details) ? " · " + usage.plan : ""}
        </Text>
        {usage ? <Details s={s} text={text} open={details} toggle={() => setDetails(!details)} /> : null}
      </View>
      {usage ? (
        <>
          <View style={s.meters}>
            {windows?.map((w, i) => (
              <Meter
                key={w.id + i}
                label={w.label}
                reading={details || w.percent >= 100 ? w : { ...w, resetsAt: null }}
                now={now}
                s={s}
                text={text}
              />
            ))}
          </View>
          {usage.balances.map((b, i) => {
            const format = (amount: number) => balanceAmount(amount, b.unit, text.language);
            const more = [
              b.used !== null && text.t("spent", { amount: format(b.used) }),
              b.limit !== null && text.t("cap", { amount: format(b.limit) }),
            ]
              .filter(Boolean)
              .join(" · ");
            return (
              <View key={i} style={{ gap: 4 }}>
                <View style={[s.wrapRow, { justifyContent: "space-between" }]}>
                  <Text style={s.meterLabel}>{b.label}</Text>
                  {b.remaining !== null ? (
                    <Text style={s.meterValue}>{text.t("left", { amount: format(b.remaining) })}</Text>
                  ) : null}
                </View>
                {more && (details || b.remaining === null) ? <Text style={s.muted}>{more}</Text> : null}
              </View>
            );
          })}
          {details || stale || now - Date.parse(usage.fetchedAt) > 300000 ? (
            <Text style={stale ? s.warning : s.small}>
              {text.t("readingAge", { time: text.relative(usage.fetchedAt, now) })}
            </Text>
          ) : null}
        </>
      ) : (
        <Text style={s.muted}>{text.t("codexMissing")}</Text>
      )}
      {details || !usage ? (
        <Pressable accessibilityRole="button" onPress={login} style={s.secondary}>
          <Text style={s.secondaryText}>{text.t("signInAgain")}</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

export function Order({
  s,
  text,
  ids,
  blocked,
  busy,
  shift,
  manage,
  first,
}: Props & {
  ids: string[];
  blocked: Set<string>;
  busy: boolean;
  shift(id: string, step: -1 | 1): void;
  manage(id: string): void;
  first(id: string): void;
}) {
  return (
    <View style={[s.card, { gap: 0, paddingVertical: 6 }]}>
      {ids.map((id, i) => {
        const paid = metered(id);
        const profile = profileName(id);
        const provider = providerName(providerOf(accountRoute(id)));
        const type = paid ? provider + " API" : provider;
        const label = profile ?? (id === codexPlan || paid ? null : id);
        const name = label ? type + " · " + label : type;
        const identity = (
          <View style={[s.grow, { paddingVertical: 8 }]}>
            <Text style={[s.body, { fontWeight: "500" }]}>{label ?? provider}</Text>
            <View style={[s.wrapRow, { gap: 4 }]}>
              <Text style={s.small}>{(label ? provider + " · " : "") + text.t(paid ? "apiKey" : "plan")}</Text>
              {paid ? <Icon name="Pencil" size={12} color={s.colors.foregroundMuted} /> : null}
            </View>
            {blocked.has(id) ? <Text style={s.warning}>{text.t(paid ? "keyCheck" : "atLimit")}</Text> : null}
          </View>
        );
        return (
          <View key={id}>
            {i > 0 ? <View style={s.divider} /> : null}
            <View style={[s.row, { gap: 4, minHeight: 48 }]}>
              {paid ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={name}
                  onPress={() => manage(id)}
                  style={[s.row, s.fill, { minHeight: 44, gap: 4 }]}
                >
                  {identity}
                </Pressable>
              ) : (
                identity
              )}
              {i > 1 && ids.length > 4 ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={text.t("useFirstNow") + " · " + name}
                  onPress={() => first(id)}
                  disabled={busy}
                  style={{ width: 40, height: 44, alignItems: "center", justifyContent: "center" }}
                >
                  <Icon name="ArrowUpToLine" size={17} color={s.colors.foregroundMuted} />
                </Pressable>
              ) : null}
              {([-1, 1] as const).map((step) => {
                const next = ids[i + step];
                const possible = !!next;
                if (!possible) return <View key={step} style={{ width: 44 }} />;
                return (
                  <Pressable
                    key={step}
                    accessibilityRole="button"
                    accessibilityLabel={text.t(step < 0 ? "moveUp" : "moveDown") + " · " + name}
                    disabled={busy}
                    onPress={() => shift(id, step)}
                    style={({ pressed }) => [
                      { width: 44, height: 44, alignItems: "center", justifyContent: "center" },
                      pressed || busy ? s.disabled : null,
                    ]}
                  >
                    <Icon name={step < 0 ? "ArrowUp" : "ArrowDown"} size={18} color={s.colors.foreground} />
                  </Pressable>
                );
              })}
            </View>
          </View>
        );
      })}
    </View>
  );
}
