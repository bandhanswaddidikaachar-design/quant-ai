import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Pressable,
  SafeAreaView,
  StatusBar,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { Hand, LogOut, Mic, ShieldCheck } from 'lucide-react-native';

import {
  QUANTID_ISSUER,
  clearStoredSession,
  loadStoredSession,
  signInWithQuantId,
  type QuantIdSession,
} from './src/lib/quantid-auth';
import { RelayClient } from './src/lib/relay-client';
import HandsControlScreen from './src/screens/HandsControlScreen';
import LiveVoiceScreen from './src/screens/LiveVoiceScreen';

const DEFAULT_RELAY_BASE_URL = 'https://ai.quantrinity.in';

type Tab = 'voice' | 'hands';

const COLORS = {
  background: '#08080A',
  surface: '#121218',
  border: '#26262F',
  text: '#F4F4F8',
  muted: '#8A8A99',
  faint: '#4A4A56',
  accent: '#7C5CFF',
  accentSoft: '#B7A6FF',
  accentGlow: '#2A1D5C',
  danger: '#FF5C7A',
};

function initials(session: QuantIdSession): string {
  const source = session.name ?? session.email ?? session.ownerId;
  return source.trim().slice(0, 1).toUpperCase() || 'Q';
}

function SignInScreen({
  signingIn,
  error,
  onSignIn,
}: {
  signingIn: boolean;
  error: string | null;
  onSignIn: () => void;
}) {
  return (
    <SafeAreaView style={styles.safeArea}>
      <StatusBar barStyle="light-content" backgroundColor={COLORS.background} />
      <View style={styles.signInBody}>
        <View style={styles.signInOrbStage}>
          <View style={styles.signInHalo} />
          <View style={styles.signInOrb}>
            <Text style={styles.signInOrbText}>Q</Text>
          </View>
        </View>
        <Text style={styles.signInTitle}>Quanti</Text>
        <Text style={styles.signInTagline}>
          Your living second brain — voice, hands, and memory across every screen.
        </Text>

        {error !== null ? <Text style={styles.errorText}>{error}</Text> : null}

        <Pressable
          onPress={onSignIn}
          disabled={signingIn}
          style={[styles.signInButton, signingIn && styles.signInButtonBusy]}
          accessibilityRole="button"
          accessibilityLabel="Sign in with QuantID"
        >
          {signingIn ? (
            <ActivityIndicator color="#FFFFFF" />
          ) : (
            <>
              <ShieldCheck color="#FFFFFF" size={18} />
              <Text style={styles.signInButtonText}>Sign in with QuantID</Text>
            </>
          )}
        </Pressable>

        <Text style={styles.signInFooter}>
          Secure OIDC · PKCE S256 · {QUANTID_ISSUER.replace('https://', '')}
        </Text>
      </View>
    </SafeAreaView>
  );
}

export default function App() {
  const [session, setSession] = useState<QuantIdSession | null>(null);
  const [booting, setBooting] = useState(true);
  const [signingIn, setSigningIn] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>('voice');

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const stored = await loadStoredSession();
      if (!cancelled) {
        setSession(stored);
        setBooting(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const relay = useMemo(() => {
    if (session === null) return null;
    return new RelayClient({
      baseUrl: DEFAULT_RELAY_BASE_URL,
      tenantId: session.tenantId,
      ownerId: session.ownerId,
      getAccessToken: () => session.accessToken,
    });
  }, [session]);

  const signIn = useCallback(async () => {
    setSigningIn(true);
    setAuthError(null);
    try {
      const result = await signInWithQuantId();
      if (result.status === 'signed_in') setSession(result.session);
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : String(err));
    } finally {
      setSigningIn(false);
    }
  }, []);

  const signOut = useCallback(async () => {
    await clearStoredSession();
    setSession(null);
    setTab('voice');
  }, []);

  if (booting) {
    return (
      <View style={styles.boot}>
        <StatusBar barStyle="light-content" backgroundColor={COLORS.background} />
        <ActivityIndicator color={COLORS.accent} />
      </View>
    );
  }

  if (session === null || relay === null) {
    return <SignInScreen signingIn={signingIn} error={authError} onSignIn={() => void signIn()} />;
  }

  return (
    <SafeAreaView style={styles.safeArea}>
      <StatusBar barStyle="light-content" backgroundColor={COLORS.background} />
      <View style={styles.personaRow}>
        <View style={styles.avatar}>
          <Text style={styles.avatarText}>{initials(session)}</Text>
        </View>
        <View style={styles.personaTextBlock}>
          <Text style={styles.personaName}>Quanti</Text>
          <Text style={styles.personaTag}>
            {session.email ?? session.ownerId} · {session.tenantId}
          </Text>
        </View>
        <Pressable
          onPress={() => void signOut()}
          style={styles.signOutButton}
          accessibilityRole="button"
          accessibilityLabel="Sign out"
        >
          <LogOut color={COLORS.muted} size={18} />
        </Pressable>
      </View>

      <View style={styles.screenBody}>
        {tab === 'voice' ? (
          <LiveVoiceScreen relay={relay} />
        ) : (
          <HandsControlScreen relay={relay} />
        )}
      </View>

      <View style={styles.tabBar}>
        <Pressable
          onPress={() => setTab('voice')}
          style={styles.tabButton}
          accessibilityRole="tab"
          accessibilityState={{ selected: tab === 'voice' }}
        >
          <Mic color={tab === 'voice' ? COLORS.accentSoft : COLORS.faint} size={20} />
          <Text style={[styles.tabLabel, tab === 'voice' && styles.tabLabelActive]}>Live Voice</Text>
        </Pressable>
        <Pressable
          onPress={() => setTab('hands')}
          style={styles.tabButton}
          accessibilityRole="tab"
          accessibilityState={{ selected: tab === 'hands' }}
        >
          <Hand color={tab === 'hands' ? COLORS.accentSoft : COLORS.faint} size={20} />
          <Text style={[styles.tabLabel, tab === 'hands' && styles.tabLabelActive]}>
            Hands &amp; Brain
          </Text>
        </Pressable>
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
    backgroundColor: COLORS.background,
  },
  boot: {
    flex: 1,
    backgroundColor: COLORS.background,
    alignItems: 'center',
    justifyContent: 'center',
  },
  personaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 20,
    paddingTop: 8,
    paddingBottom: 12,
  },
  avatar: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: COLORS.accentGlow,
    borderWidth: 1,
    borderColor: COLORS.accent,
    alignItems: 'center',
    justifyContent: 'center',
  },
  avatarText: {
    color: COLORS.accentSoft,
    fontSize: 17,
    fontWeight: '800',
  },
  personaTextBlock: {
    flex: 1,
  },
  personaName: {
    color: COLORS.text,
    fontSize: 16,
    fontWeight: '700',
  },
  personaTag: {
    color: COLORS.muted,
    fontSize: 11,
    marginTop: 2,
  },
  signOutButton: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: COLORS.surface,
    borderWidth: 1,
    borderColor: COLORS.border,
    alignItems: 'center',
    justifyContent: 'center',
  },
  screenBody: {
    flex: 1,
  },
  tabBar: {
    flexDirection: 'row',
    backgroundColor: COLORS.surface,
    borderTopWidth: 1,
    borderTopColor: COLORS.border,
    paddingTop: 10,
    paddingBottom: 14,
  },
  tabButton: {
    flex: 1,
    alignItems: 'center',
    gap: 5,
  },
  tabLabel: {
    color: COLORS.faint,
    fontSize: 11,
    fontWeight: '600',
  },
  tabLabelActive: {
    color: COLORS.accentSoft,
  },
  signInBody: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 32,
  },
  signInOrbStage: {
    width: 220,
    height: 220,
    alignItems: 'center',
    justifyContent: 'center',
  },
  signInHalo: {
    position: 'absolute',
    width: 220,
    height: 220,
    borderRadius: 110,
    backgroundColor: COLORS.accentGlow,
    opacity: 0.7,
  },
  signInOrb: {
    width: 132,
    height: 132,
    borderRadius: 66,
    backgroundColor: '#1B1236',
    borderWidth: 1.5,
    borderColor: COLORS.accent,
    alignItems: 'center',
    justifyContent: 'center',
  },
  signInOrbText: {
    color: COLORS.accentSoft,
    fontSize: 52,
    fontWeight: '800',
  },
  signInTitle: {
    color: COLORS.text,
    fontSize: 34,
    fontWeight: '800',
    marginTop: 8,
  },
  signInTagline: {
    color: COLORS.muted,
    fontSize: 14,
    lineHeight: 21,
    textAlign: 'center',
    marginTop: 10,
    maxWidth: 300,
  },
  signInButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 9,
    backgroundColor: COLORS.accent,
    borderRadius: 14,
    paddingHorizontal: 24,
    paddingVertical: 15,
    marginTop: 26,
    minWidth: 240,
  },
  signInButtonBusy: {
    opacity: 0.8,
  },
  signInButtonText: {
    color: '#FFFFFF',
    fontSize: 15,
    fontWeight: '700',
  },
  signInFooter: {
    color: COLORS.faint,
    fontSize: 11,
    textAlign: 'center',
    marginTop: 18,
  },
  errorText: {
    color: COLORS.danger,
    fontSize: 12,
    lineHeight: 18,
    textAlign: 'center',
    marginTop: 14,
    maxWidth: 320,
  },
});
