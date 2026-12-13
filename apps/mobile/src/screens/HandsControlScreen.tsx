import { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
} from 'react-native';
import { Brain, Monitor, RefreshCw, ShieldCheck, Smartphone } from 'lucide-react-native';

import type {
  MarkdownBrainFile,
  MarkdownBrainFileName,
  MuseApprovalRecord,
  PairedDevice,
  RelayClient,
  UserHandoffRecord,
} from '../lib/relay-client';

const COLORS = {
  background: '#08080A',
  surface: '#121218',
  surfaceRaised: '#181820',
  border: '#26262F',
  text: '#F4F4F8',
  muted: '#8A8A99',
  faint: '#4A4A56',
  accent: '#7C5CFF',
  accentSoft: '#B7A6FF',
  success: '#35C48A',
  danger: '#FF5C7A',
  warning: '#F5B84B',
};

function formatError(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

function DeviceIcon({ platform, color }: { platform: PairedDevice['platform']; color: string }) {
  if (platform === 'android' || platform === 'ios') {
    return <Smartphone color={color} size={16} strokeWidth={2} />;
  }
  return <Monitor color={color} size={16} strokeWidth={2} />;
}

function MarkdownView({ source }: { source: string }) {
  const lines = source.split('\n');
  return (
    <View style={styles.markdown}>
      {lines.map((line, index) => {
        const key = `${index}:${line.slice(0, 16)}`;
        if (line.startsWith('### ')) {
          return (
            <Text key={key} style={styles.mdH3}>
              {line.slice(4)}
            </Text>
          );
        }
        if (line.startsWith('## ')) {
          return (
            <Text key={key} style={styles.mdH2}>
              {line.slice(3)}
            </Text>
          );
        }
        if (line.startsWith('# ')) {
          return (
            <Text key={key} style={styles.mdH1}>
              {line.slice(2)}
            </Text>
          );
        }
        if (line.startsWith('> ')) {
          return (
            <Text key={key} style={styles.mdQuote}>
              {line.slice(2)}
            </Text>
          );
        }
        if (line.startsWith('- ') || line.startsWith('* ')) {
          return (
            <Text key={key} style={styles.mdBullet}>
              {'•  '}
              {line.slice(2)}
            </Text>
          );
        }
        if (line.trim() === '') return <View key={key} style={styles.mdSpacer} />;
        return (
          <Text key={key} style={styles.mdText}>
            {line}
          </Text>
        );
      })}
    </View>
  );
}

export default function HandsControlScreen({ relay }: { relay: RelayClient }) {
  const [devices, setDevices] = useState<PairedDevice[]>([]);
  const [approvals, setApprovals] = useState<MuseApprovalRecord[]>([]);
  const [handoffs, setHandoffs] = useState<UserHandoffRecord[]>([]);
  const [selectedDeviceId, setSelectedDeviceId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [allowedAppsText, setAllowedAppsText] = useState('in.quantrinity.quantmail');
  const [handsOn, setHandsOn] = useState(false);
  const [brainTab, setBrainTab] = useState<MarkdownBrainFileName>('SOUL.md');
  const [brainFile, setBrainFile] = useState<MarkdownBrainFile | null>(null);
  const [brainLoading, setBrainLoading] = useState(false);
  const [brainError, setBrainError] = useState<string | null>(null);

  const load = useCallback(
    async (mode: 'initial' | 'refresh' = 'refresh') => {
      if (mode === 'initial') setLoading(true);
      else setRefreshing(true);
      setError(null);
      try {
        const state = await relay.getState();
        setDevices(state.devices);
        setApprovals(state.approvals);
        setHandoffs(state.handoffs);
        setSelectedDeviceId((current) => current ?? state.devices[0]?.deviceId ?? null);
        setHandsOn(state.devices.some((device) => device.platform === 'android' && device.status !== 'offline'));
      } catch (err) {
        setError(formatError(err));
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [relay],
  );

  useEffect(() => {
    void load('initial');
  }, [load]);

  const loadBrain = useCallback(
    async (name: MarkdownBrainFileName) => {
      setBrainLoading(true);
      setBrainError(null);
      try {
        setBrainFile(await relay.getBrainFile(name));
      } catch (err) {
        setBrainError(formatError(err));
        setBrainFile(null);
      } finally {
        setBrainLoading(false);
      }
    },
    [relay],
  );

  useEffect(() => {
    void loadBrain(brainTab);
  }, [brainTab, loadBrain]);

  const selectedDevice = devices.find((device) => device.deviceId === selectedDeviceId) ?? null;
  const pendingApprovals = approvals.filter((approval) => approval.status === 'pending');
  const waitingHandoffs = handoffs.filter((handoff) => handoff.status === 'waiting_user');

  const toggleHands = useCallback(
    async (next: boolean) => {
      setError(null);
      if (!next) {
        setHandsOn(false);
        return;
      }
      const allowedApps = allowedAppsText
        .split(',')
        .map((value) => value.trim())
        .filter((value) => value !== '');
      if (allowedApps.length === 0) {
        setError('Add at least one allowed Android package before enabling Android Hands.');
        return;
      }
      if (selectedDevice?.platform === 'android') {
        setHandsOn(true);
        return;
      }
      try {
        const paired = await relay.pairDevice({
          platform: 'android',
          name: 'My Android phone',
          alias: 'phone',
          allowedApps,
          capabilities: ['read_tree', 'tap', 'type', 'swipe', 'back', 'home', 'recents', 'open_app'],
        });
        setSelectedDeviceId(paired.deviceId);
        setHandsOn(true);
        await load('refresh');
      } catch (err) {
        setError(formatError(err));
        setHandsOn(false);
      }
    },
    [allowedAppsText, load, relay, selectedDevice],
  );

  const decide = useCallback(
    async (approvalId: string, decision: 'approve' | 'deny', scope?: 'once' | 'this_chat' | 'always') => {
      try {
        await relay.decideApproval(approvalId, {
          decision,
          ...(scope !== undefined ? { scope } : {}),
        });
        await load('refresh');
      } catch (err) {
        setError(formatError(err));
      }
    },
    [load, relay],
  );

  const resolveHandoff = useCallback(
    async (handoffId: string, action: 'resume' | 'cancel') => {
      try {
        await relay.resumeHandoff(handoffId, { action });
        await load('refresh');
      } catch (err) {
        setError(formatError(err));
      }
    },
    [load, relay],
  );

  if (loading) {
    return (
      <View style={styles.center}>
        <ActivityIndicator color={COLORS.accent} />
        <Text style={styles.centerText}>Loading hands and brain…</Text>
      </View>
    );
  }

  return (
    <ScrollView
      style={styles.container}
      contentContainerStyle={styles.content}
      refreshControl={
        <RefreshControl
          refreshing={refreshing}
          onRefresh={() => void load('refresh')}
          tintColor={COLORS.accentSoft}
        />
      }
    >
      <View style={styles.headerRow}>
        <View>
          <Text style={styles.eyebrow}>HANDS &amp; BRAIN</Text>
          <Text style={styles.title}>Your devices, under consent.</Text>
        </View>
        <Pressable
          onPress={() => void load('refresh')}
          style={styles.iconButton}
          accessibilityRole="button"
          accessibilityLabel="Refresh"
        >
          <RefreshCw color={COLORS.muted} size={18} />
        </Pressable>
      </View>

      {error !== null ? <Text style={styles.errorText}>{error}</Text> : null}

      <Text style={styles.sectionLabel}>DEVICES</Text>
      {devices.length === 0 ? (
        <Text style={styles.mutedText}>No devices paired yet. Pair this phone below to begin.</Text>
      ) : (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.deviceList}>
          {devices.map((device) => {
            const selected = device.deviceId === selectedDeviceId;
            return (
              <Pressable
                key={device.deviceId}
                onPress={() => setSelectedDeviceId(device.deviceId)}
                style={[styles.deviceChip, selected && styles.deviceChipActive]}
                accessibilityRole="button"
                accessibilityState={{ selected }}
              >
                <DeviceIcon
                  platform={device.platform}
                  color={selected ? COLORS.accentSoft : COLORS.muted}
                />
                <Text style={[styles.deviceChipText, selected && styles.deviceChipTextActive]}>
                  {device.alias}
                </Text>
                <View
                  style={[
                    styles.statusDot,
                    { backgroundColor: device.status === 'offline' ? COLORS.faint : COLORS.success },
                  ]}
                />
              </Pressable>
            );
          })}
        </ScrollView>
      )}

      <View style={styles.card}>
        <View style={styles.cardHeader}>
          <View style={styles.cardTitleRow}>
            <ShieldCheck color={COLORS.accentSoft} size={18} />
            <Text style={styles.cardTitle}>Android Hands</Text>
          </View>
          <Switch
            value={handsOn}
            onValueChange={(next) => void toggleHands(next)}
            trackColor={{ false: COLORS.border, true: COLORS.accent }}
            thumbColor={handsOn ? '#FFFFFF' : '#B0B0BC'}
          />
        </View>
        <Text style={styles.cardBody}>
          Pairs your phone with an explicit package allowlist. Quanti never reads password,
          OTP, PIN, CVV, or CAPTCHA text — those screens pause automatically for you.
        </Text>
        <Text style={styles.fieldLabel}>Allowed Android packages (comma separated)</Text>
        <TextInput
          style={styles.input}
          value={allowedAppsText}
          onChangeText={setAllowedAppsText}
          placeholder="in.quantrinity.quantmail, com.whatsapp"
          placeholderTextColor={COLORS.faint}
          autoCapitalize="none"
          autoCorrect={false}
          selectionColor={COLORS.accent}
        />
      </View>

      <Text style={styles.sectionLabel}>SCOPED APPROVALS</Text>
      {pendingApprovals.length === 0 ? (
        <Text style={styles.mutedText}>Nothing is waiting for approval.</Text>
      ) : (
        pendingApprovals.map((approval) => (
          <View key={approval.approvalId} style={[styles.card, styles.approvalCard]}>
            <Text style={styles.approvalKind}>{approval.kind.replace(/_/g, ' ').toUpperCase()}</Text>
            <Text style={styles.cardTitle}>
              {approval.targetApp !== '' ? approval.targetApp : 'System action'}
            </Text>
            <Text style={styles.cardBody}>{approval.detail}</Text>
            <Text style={styles.approvalReason}>{approval.reason}</Text>
            <View style={styles.buttonRow}>
              <Pressable
                style={[styles.actionButton, styles.primaryButton]}
                onPress={() => void decide(approval.approvalId, 'approve', 'once')}
              >
                <Text style={styles.primaryButtonText}>Approve Once</Text>
              </Pressable>
              <Pressable
                style={[styles.actionButton, styles.ghostButton]}
                onPress={() => void decide(approval.approvalId, 'approve', 'this_chat')}
              >
                <Text style={styles.ghostButtonText}>This Chat</Text>
              </Pressable>
              <Pressable
                style={[styles.actionButton, styles.ghostButton]}
                onPress={() => void decide(approval.approvalId, 'approve', 'always')}
              >
                <Text style={styles.ghostButtonText}>Always</Text>
              </Pressable>
              <Pressable
                style={[styles.actionButton, styles.dangerButton]}
                onPress={() => void decide(approval.approvalId, 'deny')}
              >
                <Text style={styles.dangerButtonText}>Deny</Text>
              </Pressable>
            </View>
          </View>
        ))
      )}

      <Text style={styles.sectionLabel}>PASSWORD / CAPTCHA HANDOFF</Text>
      {waitingHandoffs.length === 0 ? (
        <Text style={styles.mutedText}>No sensitive screen is waiting for you.</Text>
      ) : (
        waitingHandoffs.map((handoff) => (
          <View key={handoff.handoffId} style={[styles.card, styles.handoffCard]}>
            <View style={styles.cardTitleRow}>
              <View style={styles.warningDot} />
              <Text style={styles.cardTitle}>{handoff.detectedLabel}</Text>
            </View>
            <Text style={styles.cardBody}>{handoff.reason}</Text>
            <Text style={styles.handoffHint}>
              Complete the step yourself on the device, then resume. Quanti never sees what you type.
            </Text>
            <View style={styles.buttonRow}>
              <Pressable
                style={[styles.actionButton, styles.primaryButton]}
                onPress={() => void resolveHandoff(handoff.handoffId, 'resume')}
              >
                <Text style={styles.primaryButtonText}>Done — Resume Agent</Text>
              </Pressable>
              <Pressable
                style={[styles.actionButton, styles.dangerButton]}
                onPress={() => void resolveHandoff(handoff.handoffId, 'cancel')}
              >
                <Text style={styles.dangerButtonText}>Cancel</Text>
              </Pressable>
            </View>
          </View>
        ))
      )}

      <View style={styles.brainHeaderRow}>
        <View style={styles.cardTitleRow}>
          <Brain color={COLORS.accentSoft} size={18} />
          <Text style={styles.sectionLabelInline}>BRAIN</Text>
        </View>
        <View style={styles.brainTabs}>
          {(['SOUL.md', 'MEMORY.md'] as MarkdownBrainFileName[]).map((name) => {
            const active = brainTab === name;
            return (
              <Pressable
                key={name}
                onPress={() => setBrainTab(name)}
                style={[styles.brainTab, active && styles.brainTabActive]}
                accessibilityRole="button"
                accessibilityState={{ selected: active }}
              >
                <Text style={[styles.brainTabText, active && styles.brainTabTextActive]}>{name}</Text>
              </Pressable>
            );
          })}
        </View>
      </View>

      <View style={styles.brainCard}>
        {brainLoading ? (
          <ActivityIndicator color={COLORS.accent} />
        ) : brainError !== null ? (
          <Text style={styles.errorText}>{brainError}</Text>
        ) : brainFile !== null ? (
          <MarkdownView source={brainFile.content} />
        ) : (
          <Text style={styles.mutedText}>No brain file returned.</Text>
        )}
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: COLORS.background,
  },
  content: {
    paddingHorizontal: 20,
    paddingBottom: 28,
    gap: 12,
  },
  center: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 12,
  },
  centerText: {
    color: COLORS.muted,
    fontSize: 13,
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingTop: 4,
  },
  eyebrow: {
    color: COLORS.muted,
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 2.4,
  },
  title: {
    color: COLORS.text,
    fontSize: 19,
    fontWeight: '700',
    marginTop: 4,
  },
  iconButton: {
    width: 38,
    height: 38,
    borderRadius: 19,
    backgroundColor: COLORS.surface,
    borderWidth: 1,
    borderColor: COLORS.border,
    alignItems: 'center',
    justifyContent: 'center',
  },
  sectionLabel: {
    color: COLORS.faint,
    fontSize: 10,
    fontWeight: '700',
    letterSpacing: 1.8,
    marginTop: 8,
  },
  sectionLabelInline: {
    color: COLORS.faint,
    fontSize: 10,
    fontWeight: '700',
    letterSpacing: 1.8,
  },
  mutedText: {
    color: COLORS.muted,
    fontSize: 13,
    lineHeight: 19,
  },
  errorText: {
    color: COLORS.danger,
    fontSize: 12,
    lineHeight: 18,
  },
  deviceList: {
    gap: 10,
    paddingVertical: 2,
  },
  deviceChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: COLORS.surface,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: 999,
    paddingHorizontal: 14,
    paddingVertical: 9,
  },
  deviceChipActive: {
    borderColor: COLORS.accent,
    backgroundColor: '#181231',
  },
  deviceChipText: {
    color: COLORS.muted,
    fontSize: 13,
    fontWeight: '700',
  },
  deviceChipTextActive: {
    color: COLORS.accentSoft,
  },
  statusDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
  },
  card: {
    backgroundColor: COLORS.surface,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: 18,
    padding: 16,
    gap: 10,
  },
  cardHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  cardTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  cardTitle: {
    color: COLORS.text,
    fontSize: 15,
    fontWeight: '700',
  },
  cardBody: {
    color: COLORS.muted,
    fontSize: 13,
    lineHeight: 19,
  },
  fieldLabel: {
    color: COLORS.faint,
    fontSize: 11,
    fontWeight: '600',
    marginTop: 2,
  },
  input: {
    backgroundColor: COLORS.surfaceRaised,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 10,
    color: COLORS.text,
    fontSize: 13,
  },
  approvalCard: {
    borderColor: '#2F2745',
  },
  approvalKind: {
    color: COLORS.accentSoft,
    fontSize: 10,
    fontWeight: '800',
    letterSpacing: 1.6,
  },
  approvalReason: {
    color: COLORS.faint,
    fontSize: 11,
    lineHeight: 16,
  },
  buttonRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
    marginTop: 2,
  },
  actionButton: {
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 9,
  },
  primaryButton: {
    backgroundColor: COLORS.accent,
  },
  primaryButtonText: {
    color: '#FFFFFF',
    fontSize: 12,
    fontWeight: '700',
  },
  ghostButton: {
    backgroundColor: COLORS.surfaceRaised,
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  ghostButtonText: {
    color: COLORS.text,
    fontSize: 12,
    fontWeight: '600',
  },
  dangerButton: {
    backgroundColor: '#2A121A',
    borderWidth: 1,
    borderColor: '#46202C',
  },
  dangerButtonText: {
    color: COLORS.danger,
    fontSize: 12,
    fontWeight: '700',
  },
  handoffCard: {
    borderColor: '#4A3A1C',
  },
  warningDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: COLORS.warning,
  },
  handoffHint: {
    color: COLORS.warning,
    fontSize: 11,
    lineHeight: 16,
  },
  brainHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 8,
  },
  brainTabs: {
    flexDirection: 'row',
    backgroundColor: COLORS.surface,
    borderRadius: 999,
    padding: 3,
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  brainTab: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 999,
  },
  brainTabActive: {
    backgroundColor: COLORS.accent,
  },
  brainTabText: {
    color: COLORS.muted,
    fontSize: 11,
    fontWeight: '600',
  },
  brainTabTextActive: {
    color: '#FFFFFF',
  },
  brainCard: {
    backgroundColor: COLORS.surface,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: 18,
    padding: 16,
    minHeight: 120,
  },
  markdown: {
    gap: 4,
  },
  mdH1: {
    color: COLORS.text,
    fontSize: 18,
    fontWeight: '800',
    marginBottom: 4,
  },
  mdH2: {
    color: COLORS.text,
    fontSize: 15,
    fontWeight: '700',
    marginTop: 8,
  },
  mdH3: {
    color: COLORS.accentSoft,
    fontSize: 13,
    fontWeight: '700',
    marginTop: 6,
  },
  mdText: {
    color: COLORS.muted,
    fontSize: 13,
    lineHeight: 19,
  },
  mdQuote: {
    color: COLORS.accentSoft,
    fontSize: 13,
    lineHeight: 19,
    fontStyle: 'italic',
    borderLeftWidth: 2,
    borderLeftColor: COLORS.accent,
    paddingLeft: 10,
  },
  mdBullet: {
    color: COLORS.muted,
    fontSize: 13,
    lineHeight: 19,
    paddingLeft: 4,
  },
  mdSpacer: {
    height: 6,
  },
});
