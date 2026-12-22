// Liquid Glass for the app's own controls (#1518): the page's bar, which
// the system has no bar of its own for here. Only controls that float over
// what is read are drawn on it, never content, as Apple asks. The system's
// bars draw their own.
import { GlassView, isGlassEffectAPIAvailable, isLiquidGlassAvailable } from 'expo-glass-effect';
import { Platform } from 'react-native';

export { GlassView };

/** Whether the phone draws Liquid Glass: iOS 26 on. Elsewhere, a bar keeps its own background. */
export const GLASS =
  Platform.OS === 'ios' && isLiquidGlassAvailable() && isGlassEffectAPIAvailable();
