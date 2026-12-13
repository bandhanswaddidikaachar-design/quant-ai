import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Animated,
  Easing,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import * as Speech from 'expo-speech';
import { Mic, Send, Square } from 'lucide-react-native';

import type { RelayClient, VoiceTurn } from '../lib/relay-client';

type VoiceLanguage = 'en-IN' | 'hi-IN' | 'hi-Latn';
type VoicePhase = 'idle' | 'listening' | 'thinking' | 'speaking';
type DeviceAlias = '@PC' | '@Phone';

const LANGUAGES: { id: VoiceLanguage; label: string }[] = [
  { id: 'en-IN', label: 'English' },
  { id: 'hi-IN', label: 'हिन्दी' },
  { id: 'hi-Latn', label: 'Hinglish' },
];

const PHASE_LABEL: Record<VoicePhase, string> = {
  idle: 'Tap the orb to start listening',
  listening: 'Listening…',
  thinking: 'Thinking…',
  speaking: 'Speaking — tap to interrupt',
};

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
  accentGlow: '#5B3FE0',
  success: '#35C48A',
  danger: '#FF5C7A',
};

function formatError(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

function localReply(text: string): string {
  const mention = /^\s*@(pc|phone)\b/i.exec(text);
  if (mention) {
    const target = (mention[1] ?? '').toLowerCase() === 'phone' ? 'your phone' : 'your PC';
    const instruction = text.slice(mention[0].length).trim();
    return instruction !== ''
      ? `On it — ${instruction} on ${target}.`
      : `I'm listening for a command for ${target}.`;
  }
  return `I'm here. You said: "${text}".`;
}

export default function LiveVoiceScreen({ relay }: { relay: RelayClient }) {
  const [language, setLanguage] = useState<VoiceLanguage>('en-IN');
  const [phase, setPhase] = useState<VoicePhase>('idle');
  const [draft, setDraft] = useState('');
  const [caption, setCaption] = useState('');
  const [turns, setTurns] = useState<VoiceTurn[]>([]);
  const [deviceAlias, setDeviceAlias] = useState<DeviceAlias>('@PC');
  const [onlineAliases, setOnlineAliases] = useState<Record<string, boolean>>({});
  const [error, setError] = useState<string | null>(null);

  const sessionIdRef = useRef<string | null>(null);
  const streamTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const pulse = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(pulse, {
          toValue: 1,
          duration: 1900,
          easing: Easing.inOut(Easing.ease),
          useNativeDriver: true,
        }),
        Animated.timing(pulse, {
          toValue: 0,
          duration: 1900,
          easing: Easing.inOut(Easing.ease),
          useNativeDriver: true,
        }),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [pulse]);

  useEffect(() => {
    return () => {
      if (streamTimerRef.current !== null) clearInterval(streamTimerRef.current);
      void Speech.stop();
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const state = await relay.getState();
        if (cancelled) return;
        const online: Record<string, boolean> = {};
        for (const device of state.devices) {
          online[device.alias.toLowerCase()] = device.status !== 'offline';
        }
        setOnlineAliases(online);
      } catch {
        // The voice screen is offline-first; presence is best effort.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [relay]);

  const streamCaption = useCallback((text: string) => {
    if (streamTimerRef.current !== null) {
      clearInterval(streamTimerRef.current);
      streamTimerRef.current = null;
    }
    setCaption('');
    let index = 0;
    streamTimerRef.current = setInterval(() => {
      index = Math.min(text.length, index + 3);
      setCaption(text.slice(0, index));
      if (index >= text.length && streamTimerRef.current !== null) {
        clearInterval(streamTimerRef.current);
        streamTimerRef.current = null;
      }
    }, 34);
  }, []);

  const speak = useCallback(
    (text: string) => {
      if (text.trim() === '') {
        setPhase('idle');
        return;
      }
      setPhase('speaking');
      void Speech.stop().then(() => {
        Speech.speak(text, {
          language,
          rate: 1.0,
          pitch: 1.02,
          onDone: () => setPhase('idle'),
          onStopped: () => {},
          onError: () => setPhase('idle'),
        });
      });
    },
    [language],
  );

  const ensureSession = useCallback(async (): Promise<string | null> => {
    if (sessionIdRef.current !== null) return sessionIdRef.current;
    try {
      const started = await relay.startVoiceSession({
        language,
        asrEngine: 'browser-native',
        ttsEngine: 'browser-native',
        voiceId: 'preset:nova',
        retainMicAudio: false,
      });
      sessionIdRef.current = started.sessionId;
      return started.sessionId;
    } catch (err) {
      setError(formatError(err));
      return null;
    }
  }, [language, relay]);

  const bargeIn = useCallback(async () => {
    await Speech.stop();
    const sessionId = sessionIdRef.current;
    if (sessionId !== null) {
      try {
        await relay.interruptVoiceSession(sessionId, { reason: 'user barge-in' });
      } catch {
        // Interruption is local-first; a relay hiccup must not block barge-in.
      }
    }
    setPhase('listening');
  }, [relay]);

  const submit = useCallback(async () => {
    const text = draft.trim();
    if (text === '') return;
    setDraft('');
    setError(null);
    setPhase('thinking');

    const mention = /^\s*@(pc|phone)\b/i.exec(text);
    if (mention !== null) {
      setDeviceAlias((mention[1] ?? '').toLowerCase() === 'phone' ? '@Phone' : '@PC');
    }

    const localTurn: VoiceTurn = {
      turnId: `local_user_${Date.now()}`,
      role: 'user',
      transcript: text,
      language,
      interrupted: false,
      createdAt: new Date().toISOString(),
    };
    setTurns((previous) => [...previous, localTurn]);

    const sessionId = await ensureSession();
    if (sessionId === null) {
      const reply = localReply(text);
      streamCaption(reply);
      speak(reply);
      return;
    }

    try {
      const result = await relay.submitVoiceTurn(sessionId, { transcript: text, language });
      setTurns([...result.session.turns]);
      streamCaption(result.assistantTurn.transcript);
      speak(result.assistantTurn.transcript);
    } catch (err) {
      setError(formatError(err));
      const reply = localReply(text);
      streamCaption(reply);
      speak(reply);
    }
  }, [draft, ensureSession, language, relay, speak, streamCaption]);

  const toggleOrb = useCallback(async () => {
    if (phase === 'speaking') {
      await bargeIn();
      return;
    }
    if (phase === 'listening') {
      setPhase('idle');
      return;
    }
    setError(null);
    setPhase('listening');
    void ensureSession();
  }, [bargeIn, ensureSession, phase]);

  const orbScale = pulse.interpolate({ inputRange: [0, 1], outputRange: [1, 1.07] });
  const haloOpacity = pulse.interpolate({ inputRange: [0, 1], outputRange: [0.16, 0.34] });
  const isSpeaking = phase === 'speaking';

  return (
    <KeyboardAvoidingView
      style={styles.container}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
    >
      <View style={styles.topRow}>
        <Text style={styles.eyebrow}>LIVE VOICE</Text>
        <View style={styles.languageRow}>
          {LANGUAGES.map((item) => {
            const active = item.id === language;
            return (
              <Pressable
                key={item.id}
                onPress={() => {
                  setLanguage(item.id);
                  if (phase === 'speaking') void bargeIn();
                }}
                style={[styles.languagePill, active && styles.languagePillActive]}
                accessibilityRole="button"
                accessibilityState={{ selected: active }}
              >
                <Text style={[styles.languageText, active && styles.languageTextActive]}>
                  {item.label}
                </Text>
              </Pressable>
            );
          })}
        </View>
      </View>

      <View style={styles.deviceRow}>
        {(['@PC', '@Phone'] as DeviceAlias[]).map((alias) => {
          const selected = alias === deviceAlias;
          const key = alias === '@PC' ? 'pc' : 'phone';
          const online = onlineAliases[key] === true;
          return (
            <Pressable
              key={alias}
              onPress={() => setDeviceAlias(alias)}
              style={[styles.devicePill, selected && styles.devicePillActive]}
              accessibilityRole="button"
              accessibilityState={{ selected }}
            >
              <View
                style={[
                  styles.deviceDot,
                  { backgroundColor: online ? COLORS.success : COLORS.faint },
                ]}
              />
              <Text style={[styles.deviceText, selected && styles.deviceTextActive]}>{alias}</Text>
              <Text style={styles.deviceState}>{online ? 'online' : 'offline'}</Text>
            </Pressable>
          );
        })}
      </View>

      <View style={styles.orbStage}>
        <Animated.View
          style={[
            styles.halo,
            { opacity: haloOpacity, transform: [{ scale: orbScale }] },
          ]}
          pointerEvents="none"
        />
        <Animated.View
          style={[styles.haloInner, { opacity: haloOpacity, transform: [{ scale: orbScale }] }]}
          pointerEvents="none"
        />
        <Pressable
          onPress={() => void toggleOrb()}
          style={styles.orbPressable}
          accessibilityRole="button"
          accessibilityLabel={isSpeaking ? 'Interrupt Quanti' : 'Start listening'}
        >
          <View style={[styles.orb, isSpeaking && styles.orbSpeaking]}>
            {isSpeaking ? (
              <Square color={COLORS.text} size={34} strokeWidth={2.4} />
            ) : (
              <Mic color={COLORS.text} size={38} strokeWidth={2.2} />
            )}
          </View>
        </Pressable>
      </View>

      <Text style={styles.phaseLabel}>{PHASE_LABEL[phase]}</Text>

      <View style={styles.captionCard}>
        <Text style={styles.captionLabel}>LIVE CAPTIONS</Text>
        <Text style={styles.captionText}>
          {caption !== '' ? caption : 'Say “@PC open my notes” or type a command below.'}
          {isSpeaking ? <Text style={styles.caret}> |</Text> : null}
        </Text>
      </View>

      <ScrollView
        style={styles.turnList}
        contentContainerStyle={styles.turnListContent}
        keyboardShouldPersistTaps="handled"
      >
        {turns.slice(-3).map((turn) => (
          <View key={turn.turnId} style={styles.turnRow}>
            <Text style={styles.turnRole}>{turn.role === 'user' ? 'You' : 'Quanti'}</Text>
            <Text style={[styles.turnText, turn.role === 'assistant' && styles.turnTextAssistant]}>
              {turn.transcript}
            </Text>
          </View>
        ))}
      </ScrollView>

      {error !== null ? <Text style={styles.errorText}>{error}</Text> : null}

      <View style={styles.composer}>
        <TextInput
          style={styles.input}
          value={draft}
          onChangeText={setDraft}
          placeholder="Talk or type…"
          placeholderTextColor={COLORS.faint}
          multiline
          maxLength={1200}
          selectionColor={COLORS.accent}
          onSubmitEditing={() => void submit()}
        />
        <Pressable
          onPress={() => void submit()}
          style={[styles.sendButton, draft.trim() === '' && styles.sendButtonDisabled]}
          disabled={draft.trim() === ''}
          accessibilityRole="button"
          accessibilityLabel="Send"
        >
          <Send color={draft.trim() === '' ? COLORS.faint : COLORS.text} size={20} />
        </Pressable>
      </View>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    paddingHorizontal: 20,
    paddingTop: 8,
  },
  topRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  eyebrow: {
    color: COLORS.muted,
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 2.4,
  },
  languageRow: {
    flexDirection: 'row',
    backgroundColor: COLORS.surface,
    borderRadius: 999,
    padding: 3,
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  languagePill: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 999,
  },
  languagePillActive: {
    backgroundColor: COLORS.accent,
  },
  languageText: {
    color: COLORS.muted,
    fontSize: 11,
    fontWeight: '600',
  },
  languageTextActive: {
    color: '#FFFFFF',
  },
  deviceRow: {
    flexDirection: 'row',
    marginTop: 14,
    gap: 10,
  },
  devicePill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    backgroundColor: COLORS.surface,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: 999,
    paddingHorizontal: 12,
    paddingVertical: 7,
  },
  devicePillActive: {
    borderColor: COLORS.accent,
    backgroundColor: '#181231',
  },
  deviceDot: {
    width: 7,
    height: 7,
    borderRadius: 4,
  },
  deviceText: {
    color: COLORS.muted,
    fontSize: 12,
    fontWeight: '700',
  },
  deviceTextActive: {
    color: COLORS.accentSoft,
  },
  deviceState: {
    color: COLORS.faint,
    fontSize: 10,
    fontWeight: '600',
  },
  orbStage: {
    height: 260,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 4,
  },
  halo: {
    position: 'absolute',
    width: 248,
    height: 248,
    borderRadius: 124,
    backgroundColor: COLORS.accentGlow,
  },
  haloInner: {
    position: 'absolute',
    width: 196,
    height: 196,
    borderRadius: 98,
    backgroundColor: COLORS.accent,
  },
  orbPressable: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  orb: {
    width: 138,
    height: 138,
    borderRadius: 69,
    backgroundColor: '#1B1236',
    borderWidth: 1.5,
    borderColor: COLORS.accent,
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: COLORS.accent,
    shadowOpacity: 0.55,
    shadowRadius: 30,
    shadowOffset: { width: 0, height: 0 },
    elevation: 18,
  },
  orbSpeaking: {
    backgroundColor: '#2A1030',
    borderColor: COLORS.accentSoft,
  },
  phaseLabel: {
    color: COLORS.accentSoft,
    textAlign: 'center',
    fontSize: 13,
    fontWeight: '600',
    letterSpacing: 0.3,
    marginTop: -18,
    marginBottom: 16,
  },
  captionCard: {
    backgroundColor: COLORS.surface,
    borderColor: COLORS.border,
    borderWidth: 1,
    borderRadius: 18,
    paddingHorizontal: 16,
    paddingVertical: 14,
  },
  captionLabel: {
    color: COLORS.faint,
    fontSize: 10,
    fontWeight: '700',
    letterSpacing: 1.8,
    marginBottom: 7,
  },
  captionText: {
    color: COLORS.text,
    fontSize: 15,
    lineHeight: 22,
  },
  caret: {
    color: COLORS.accentSoft,
  },
  turnList: {
    flexGrow: 0,
    maxHeight: 120,
    marginTop: 12,
  },
  turnListContent: {
    gap: 8,
    paddingBottom: 4,
  },
  turnRow: {
    flexDirection: 'row',
    gap: 10,
  },
  turnRole: {
    width: 52,
    color: COLORS.faint,
    fontSize: 11,
    fontWeight: '700',
    paddingTop: 2,
    textTransform: 'uppercase',
  },
  turnText: {
    flex: 1,
    color: COLORS.muted,
    fontSize: 13,
    lineHeight: 19,
  },
  turnTextAssistant: {
    color: COLORS.text,
  },
  errorText: {
    color: COLORS.danger,
    fontSize: 12,
    marginTop: 8,
  },
  composer: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: 10,
    backgroundColor: COLORS.surfaceRaised,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: 22,
    paddingLeft: 16,
    paddingRight: 8,
    paddingVertical: 8,
    marginTop: 12,
    marginBottom: 10,
  },
  input: {
    flex: 1,
    color: COLORS.text,
    fontSize: 15,
    maxHeight: 96,
    paddingTop: 8,
    paddingBottom: 8,
  },
  sendButton: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: COLORS.accent,
    alignItems: 'center',
    justifyContent: 'center',
  },
  sendButtonDisabled: {
    backgroundColor: COLORS.surface,
  },
});
