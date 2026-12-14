import React, { useState, useEffect, useCallback, forwardRef } from 'react';
import {
  ScrollView,
  ScrollViewProps,
  View,
  ViewProps,
  KeyboardAvoidingView,
  Keyboard,
  Platform,
  StyleSheet,
  ViewStyle,
  Dimensions,
  LayoutChangeEvent,
} from 'react-native';

export interface KeyboardAwareFormScrollViewProps extends ScrollViewProps {
  extraPadding?: number;
}

/**
 * Universal KeyboardAwareFormScrollView component
 * Ensures that when the Android or iOS soft keyboard opens:
 * 1. The ScrollView gains extra bottom padding equal to keyboardHeight + extraPadding (default 80dp).
 * 2. Any focused input field near the bottom can be easily scrolled into full view above the keyboard.
 * 3. All bottom fields, calculation summaries, and Submit/Save buttons remain completely accessible.
 * 4. keyboardShouldPersistTaps is set to "handled" to allow immediate tapping without keyboard dismissal.
 */
export const KeyboardAwareFormScrollView = forwardRef<any, KeyboardAwareFormScrollViewProps>(
  ({ contentContainerStyle, extraPadding = 80, children, ...props }, ref) => {
    const [keyboardHeight, setKeyboardHeight] = useState<number>(0);

    useEffect(() => {
      const showEvent = Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow';
      const hideEvent = Platform.OS === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide';

      const showSubscription = Keyboard.addListener(showEvent, (e) => {
        const height = e?.endCoordinates?.height || 0;
        setKeyboardHeight(height);
      });

      const hideSubscription = Keyboard.addListener(hideEvent, () => {
        setKeyboardHeight(0);
      });

      return () => {
        showSubscription.remove();
        hideSubscription.remove();
      };
    }, []);

    const flatStyle = (StyleSheet.flatten(contentContainerStyle) || {}) as ViewStyle;
    const basePaddingBottom =
      typeof flatStyle.paddingBottom === 'number' ? flatStyle.paddingBottom : 40;

    const dynamicPaddingBottom =
      keyboardHeight > 0 ? basePaddingBottom + keyboardHeight + extraPadding : basePaddingBottom;

    return (
      <ScrollView
        ref={ref as any}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="interactive"
        showsVerticalScrollIndicator={false}
        {...props}
        contentContainerStyle={[contentContainerStyle, { paddingBottom: dynamicPaddingBottom }]}
      >
        {children}
      </ScrollView>
    );
  }
);

KeyboardAwareFormScrollView.displayName = 'KeyboardAwareFormScrollView';

/**
 * Custom hook providing live keyboard height for non-scrollable containers
 */
export const useKeyboardHeight = () => {
  const [keyboardHeight, setKeyboardHeight] = useState<number>(0);

  useEffect(() => {
    const showEvent = Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow';
    const hideEvent = Platform.OS === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide';

    const showSubscription = Keyboard.addListener(showEvent, (e) => {
      setKeyboardHeight(e?.endCoordinates?.height || 0);
    });

    const hideSubscription = Keyboard.addListener(hideEvent, () => {
      setKeyboardHeight(0);
    });

    return () => {
      showSubscription.remove();
      hideSubscription.remove();
    };
  }, []);

  return keyboardHeight;
};

/**
 * Hook returning keyboard visibility, overlap height, and outer layout callback
 * for Android/iOS views that manually offset bottom toolbars or chat inputs.
 */
export const useAndroidKeyboardOverlap = (enabled = true) => {
  const [isKeyboardVisible, setIsKeyboardVisible] = useState(false);
  const [overlap, setOverlap] = useState(0);
  const [outerHeight, setOuterHeight] = useState(0);

  useEffect(() => {
    if (!enabled) {
      setIsKeyboardVisible(false);
      setOverlap(0);
      return;
    }

    const showEvent = Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow';
    const hideEvent = Platform.OS === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide';

    const showSub = Keyboard.addListener(showEvent, (e) => {
      const kbHeight = e?.endCoordinates?.height || 0;
      setIsKeyboardVisible(true);
      if (Platform.OS === 'android') {
        const winHeight = Dimensions.get('window').height;
        const calculated = outerHeight > 0 && outerHeight >= winHeight - 40 ? kbHeight : Math.max(0, kbHeight - 24);
        setOverlap(calculated);
      } else {
        setOverlap(kbHeight);
      }
    });

    const hideSub = Keyboard.addListener(hideEvent, () => {
      setIsKeyboardVisible(false);
      setOverlap(0);
    });

    return () => {
      showSub.remove();
      hideSub.remove();
    };
  }, [enabled, outerHeight]);

  const onOuterLayout = useCallback((event: LayoutChangeEvent) => {
    const h = event?.nativeEvent?.layout?.height || 0;
    if (h > 0) setOuterHeight(h);
  }, []);

  return { isKeyboardVisible, overlap, onOuterLayout };
};

export interface KeyboardSafeViewProps extends ViewProps {
  excludeSafeBottom?: boolean;
  children?: React.ReactNode;
}

/**
 * Modal / screen wrapper that keeps content clear of the soft keyboard on both iOS and Android.
 */
export const KeyboardSafeView: React.FC<KeyboardSafeViewProps> = ({
  children,
  style,
  excludeSafeBottom = true,
  ...props
}) => {
  const keyboardHeight = useKeyboardHeight();

  if (Platform.OS === 'ios') {
    return (
      <KeyboardAvoidingView behavior="padding" style={style} {...props}>
        {children}
      </KeyboardAvoidingView>
    );
  }

  return (
    <View
      style={[
        style,
        keyboardHeight > 0 ? { paddingBottom: excludeSafeBottom ? Math.max(0, keyboardHeight - 16) : keyboardHeight } : null,
      ]}
      {...props}
    >
      {children}
    </View>
  );
};

export default KeyboardAwareFormScrollView;
