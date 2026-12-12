import { Ionicons } from '@expo/vector-icons';
import { createBottomTabNavigator } from '@react-navigation/bottom-tabs';
import { DefaultTheme, NavigationContainer, type Theme } from '@react-navigation/native';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useEffect, useState, type ReactNode } from 'react';
import { ScrollView, StyleSheet } from 'react-native';
import { colors, space } from '../theme';
import { PagesTab, type PagesTools } from './PagesTab';

type TabParams = { Pages: undefined; You: undefined };

const Tab = createBottomTabNavigator<TabParams>();

const THEME: Theme = {
  ...DefaultTheme,
  colors: {
    ...DefaultTheme.colors,
    primary: colors.primary,
    background: colors.background,
    card: colors.card,
    text: colors.foreground,
    border: colors.border,
  },
};

/**
 * The app once the vault is open: tabs at the bottom (#1013, Navigation B),
 * Pages and You for now; Search and New come with their steps. Everything
 * loaded is held for this open vault only: locking draws the locked screen
 * in its place, and the cache of what was loaded is emptied.
 */
export function SignedInTabs({ pages, you }: { pages: PagesTools; you: ReactNode }) {
  const [queries] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          // A list that fails says so, with Try again; nothing is retried behind the person's back.
          queries: { retry: false, staleTime: 30_000 },
        },
      }),
  );
  // What was loaded holds decrypted names: it goes when the tabs do, on
  // Lock or signing out, and a load still running then lands nowhere.
  useEffect(
    () => () => {
      void queries.cancelQueries();
      queries.clear();
    },
    [queries],
  );
  const { words } = pages;
  return (
    <QueryClientProvider client={queries}>
      <NavigationContainer theme={THEME}>
        <Tab.Navigator
          screenOptions={{
            tabBarActiveTintColor: colors.primary,
            tabBarInactiveTintColor: colors.muted,
            headerStyle: { backgroundColor: colors.background },
            headerTitleStyle: { color: colors.foreground },
            headerShadowVisible: false,
          }}
        >
          <Tab.Screen
            name="Pages"
            options={{
              title: words.pages.tab,
              headerShown: false,
              tabBarButtonTestID: 'tab-pages',
              tabBarIcon: ({ color, size, focused }) => (
                <Ionicons
                  name={focused ? 'document-text' : 'document-text-outline'}
                  size={size}
                  color={color}
                />
              ),
            }}
          >
            {() => <PagesTab tools={pages} />}
          </Tab.Screen>
          <Tab.Screen
            name="You"
            options={{
              title: words.pages.you,
              tabBarButtonTestID: 'tab-you',
              tabBarIcon: ({ color, size, focused }) => (
                <Ionicons
                  name={focused ? 'person-circle' : 'person-circle-outline'}
                  size={size}
                  color={color}
                />
              ),
            }}
          >
            {() => (
              <ScrollView testID="you" contentContainerStyle={styles.you}>
                {you}
              </ScrollView>
            )}
          </Tab.Screen>
        </Tab.Navigator>
      </NavigationContainer>
    </QueryClientProvider>
  );
}

const styles = StyleSheet.create({
  you: { padding: space.edge, gap: space.medium },
});
