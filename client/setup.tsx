import { openExternalUrl, useRpc } from "@getpaseo/plugin/client";
import { copyText, Icon, Modal, TextInput } from "@getpaseo/plugin/client/react-native";
import { useEffect, useRef, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { slug } from "../shared/names";
import { codexLogin, editKey, removeCodex } from "../shared/contracts";
import { providers, type Provider } from "../shared/routes";
import { Button } from "./dialogs";
import type { Strings } from "./i18n";
import type { Styles } from "./styles";

interface Props {
  text: Strings;
  s: Styles;
  onClose(): void;
  onDone(): void;
}
export function providerName(p: Provider) {
  return p === "claude" ? "Claude" : "Codex";
}

export function AddDialog({
  s,
  text,
  onClose,
  onPlan,
  onKey,
}: Omit<Props, "onDone"> & {
  onPlan(p: Provider): void;
  onKey(p: Provider): void;
}) {
  return (
    <Modal
      open
      title={text.t("addAccount")}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <Modal.Content>
        {(["subscription", "apiKey"] as const).map((kind) => (
          <View key={kind} style={{ gap: 4 }}>
            <Text style={s.sectionTitle}>{text.t(kind === "apiKey" ? "apiKeys" : kind)}</Text>
            {providers.map((p) => {
              const key = kind === "apiKey";

              return (
                <Pressable
                  key={p}
                  accessibilityRole="button"
                  accessibilityLabel={providerName(p) + " · " + text.t(kind)}
                  onPress={() => (key ? onKey(p) : onPlan(p))}
                  style={({ pressed }) => [s.row, { minHeight: 48 }, pressed ? s.disabled : null]}
                >
                  <Icon name={key ? "KeyRound" : "UserRound"} size={18} color={s.colors.foregroundMuted} />
                  <Text style={[s.body, s.fill]}>{providerName(p)}</Text>
                  <Text style={s.muted}>{text.t(key ? "connect" : "signIn")}</Text>
                  <Icon name="ChevronRight" size={16} color={s.colors.foregroundMuted} />
                </Pressable>
              );
            })}
          </View>
        ))}
      </Modal.Content>
    </Modal>
  );
}

function AccountName({
  s,
  text,
  value,
  change,
}: {
  s: Styles;
  text: Strings;
  value: string;
  change(value: string): void;
}) {
  return (
    <View style={{ gap: 6 }}>
      <Text style={s.body}>{text.t("accountName")}</Text>
      <TextInput
        style={s.input}
        value={value}
        onChangeText={change}
        autoCapitalize="none"
        autoCorrect={false}
        maxLength={48}
        accessibilityLabel={text.t("accountName")}
        placeholder={text.t("nameExample")}
        placeholderTextColor={s.colors.foregroundMuted}
      />
      {value && value !== slug(value) ? <Text style={s.small}>{slug(value) ?? "–"}</Text> : null}
    </View>
  );
}

export function KeyDialog({
  provider,
  profile,
  replace,
  text,
  s,
  onClose,
  onDone,
}: Props & { provider: Provider; profile?: string; replace: boolean }) {
  const rpc = useRpc(editKey);
  const [name, setName] = useState("");
  const selected = replace ? profile : slug(name);
  const [value, setValue] = useState("");
  const [removing, setRemoving] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  async function save() {
    if (saving || selected === null) return;
    setSaving(true);
    setError("");
    try {
      // Intentionally bypass mutation/query caches. Never display transport
      // errors, since an intermediary may include the original request.
      const result = await rpc({ provider, profile: selected, replace, value: removing ? null : value.trim() });
      if (result.status === "saved" || result.status === "removed") {
        setValue("");
        onDone();
        return;
      }
      setError(
        text.t(
          result.status === "invalid"
            ? "keyInvalid"
            : result.status === "in-use"
              ? "keyBusy"
              : result.status === "changed"
                ? replace
                  ? "keyChanged"
                  : "existingName"
                : "keyFailed",
        ),
      );
    } catch {
      setError(text.t("keyFailed"));
    } finally {
      setSaving(false);
    }
  }
  return (
    <Modal
      title={providerName(provider) + " · " + text.t("apiKey") + (profile ? " · " + profile : "")}
      open
      onOpenChange={(open) => {
        if (!open && !saving) onClose();
      }}
    >
      <Modal.Content>
        <Text style={s.muted}>{text.t(removing ? "keyRemove" : "keyHelp")}</Text>
        {!replace ? <AccountName s={s} text={text} value={name} change={setName} /> : null}
        {!removing && (
          <TextInput
            style={s.input}
            value={value}
            secureTextEntry
            autoComplete="off"
            autoCorrect={false}
            autoCapitalize="none"
            placeholderTextColor={s.colors.foregroundMuted}
            placeholder={text.t("keyInput")}
            accessibilityLabel={text.t("keyInput")}
            editable={!saving}
            onChangeText={setValue}
            onSubmitEditing={() => {
              if (value.trim()) void save();
            }}
          />
        )}
        {error ? <Text style={s.danger}>{error}</Text> : null}
        <View style={s.dialogActions}>
          <Button
            s={s}
            label={text.t(removing ? "removeConfirm" : replace ? "keyReplace" : "save")}
            onPress={() => void save()}
            kind={removing ? "danger" : "primary"}
            disabled={saving || selected === null || (!removing && !value.trim())}
          />
          {replace && !removing ? (
            <Button
              s={s}
              label={text.t("remove")}
              kind="secondary"
              disabled={saving}
              onPress={() => {
                setRemoving(true);
                setError("");
                setValue("");
              }}
            />
          ) : null}
          <Button s={s} label={text.t("cancel")} kind="secondary" disabled={saving} onPress={onClose} />
        </View>
      </Modal.Content>
    </Modal>
  );
}

export function DeviceDialog({
  connected,
  profile,
  text,
  s,
  onClose,
  onDone,
}: Props & { profile?: string; connected: boolean }) {
  const remove = useRpc(removeCodex);
  const [removing, setRemoving] = useState(false);
  const [name, setName] = useState("");
  const selected = connected ? profile : slug(name);
  const rpc = useRpc(codexLogin);
  const [device, setDevice] = useState<{ session: string; code: string } | null>(null);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState("");
  const closed = useRef(false);
  const cancel = (session: string) => void rpc({ action: "cancel", session }).catch(() => undefined);
  async function start() {
    setStarting(true);
    setError("");
    try {
      if (selected === null) return;
      if (removing && profile) {
        const result = await remove({ profile });
        if (result.status === "removed") onDone();
        else setError(text.t(result.status === "in-use" ? "profileBusy" : "deviceFailed"));
        return;
      }
      const result = await rpc({ action: "start", profile: selected, replace: connected });
      if (result.status === "code") {
        if (closed.current) cancel(result.session);
        else setDevice(result);
      } else setError(text.t(result.status === "busy" ? "deviceBusy" : "deviceFailed"));
    } catch {
      setError(text.t("deviceFailed"));
    } finally {
      setStarting(false);
    }
  }
  useEffect(() => {
    if (!device) return;
    let disposed = false;
    let timer: ReturnType<typeof setTimeout>;
    async function poll(session: string) {
      const result = await rpc({ action: "poll", session }).catch(() => null);
      if (disposed || closed.current) return;
      if (result?.status === "connected") onDone();
      else if (!result || result.status === "pending") timer = setTimeout(() => void poll(session), 2500);
      else {
        setDevice(null);
        setError(text.t("deviceFailed"));
      }
    }
    timer = setTimeout(() => void poll(device.session), 2000);
    return () => {
      disposed = true;
      clearTimeout(timer);
    };
  }, [device, onDone, rpc, text]);
  function close() {
    closed.current = true;
    if (device) cancel(device.session);
    onClose();
  }
  return (
    <Modal
      open
      title={"Codex · " + (profile ?? text.t("subscription"))}
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <Modal.Content>
        {device ? (
          <View style={{ gap: 12 }}>
            <Text style={s.body}>{text.t("deviceCode")}</Text>
            <Text selectable style={[s.email, { letterSpacing: 2 }]}>
              {device.code}
            </Text>
            <Button
              kind="secondary"
              s={s}
              label={text.t("deviceCopy")}
              onPress={() => void copyText(device.code).catch(() => undefined)}
            />
            <Button
              s={s}
              label={text.t("loginOpen")}
              onPress={() =>
                void openExternalUrl("https://auth.openai.com/codex/device").catch(() =>
                  setError("https://auth.openai.com/codex/device"),
                )
              }
            />
            <Text style={s.muted}>{text.t("deviceWaiting")}</Text>
          </View>
        ) : (
          <>
            <Text style={s.body}>{text.t(removing ? "profileRemove" : "deviceIntro")}</Text>
            {!connected ? <AccountName s={s} text={text} value={name} change={setName} /> : null}
            {connected && !removing ? (
              <Text style={s.warning}>{text.t(profile ? "profileReplace" : "deviceReplace")}</Text>
            ) : null}
            <Button
              s={s}
              kind={removing ? "danger" : "primary"}
              label={text.t(removing ? "removeConfirm" : starting ? "loginFinishing" : "signIn")}
              onPress={() => void start()}
              disabled={starting || selected === null}
            />
            {profile && !removing ? (
              <Button
                s={s}
                label={text.t("remove")}
                disabled={starting}
                onPress={() => setRemoving(true)}
                kind="secondary"
              />
            ) : null}
          </>
        )}
        {error ? (
          <Text selectable style={s.danger}>
            {error}
          </Text>
        ) : null}
        <Button kind="secondary" s={s} label={text.t("cancel")} onPress={close} />
      </Modal.Content>
    </Modal>
  );
}
