import React, { useEffect, useState } from 'react';
import { Image, NativeModules, Platform, StyleProp, Text, View, ViewStyle, TextStyle } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';

const { ZunaFilePicker } = NativeModules;

export type AvatarPortalRole = 'Admin' | 'Teacher' | 'Student';

const LEGACY_TEACHER_AVATAR_KEY = '@zuna_saved_teacher_avatar';

/**
 * Accepts only persistent image URIs (data URI, HTTPS/HTTP URL, or local permanent file URI).
 * Rejects temporary Android `content://` URIs and bare filenames like `IMG_001.jpg` which expire
 * after activity restart and leave a blank green circle.
 */
export function isValidPersistentAvatarUri(raw: any): boolean {
  if (typeof raw !== 'string') return false;
  const s = raw.trim();
  if (!s) return false;
  return (
    s.startsWith('data:image/') ||
    s.startsWith('https://') ||
    s.startsWith('http://') ||
    s.startsWith('file://')
  );
}

export function normalizeAvatarUri(raw: any): string | null {
  return isValidPersistentAvatarUri(raw) ? String(raw).trim() : null;
}

export function getAvatarStorageKey(
  role: AvatarPortalRole,
  userId?: string | null,
  subId?: string | null,
): string {
  const uid = String(userId || 'default').trim() || 'default';
  const sub = subId ? `_${String(subId).trim()}` : '';
  return `@zuna_avatar_${role}_${uid}${sub}`;
}

export async function loadSavedAvatar(
  role: AvatarPortalRole,
  userId?: string | null,
  subId?: string | null,
): Promise<string | null> {
  try {
    if (subId) {
      const subVal = await AsyncStorage.getItem(getAvatarStorageKey(role, userId, subId));
      const cleanSub = normalizeAvatarUri(subVal);
      if (cleanSub) return cleanSub;
      if (subVal && !cleanSub) {
        await AsyncStorage.removeItem(getAvatarStorageKey(role, userId, subId)).catch(() => { });
      }
    }

    const userKey = getAvatarStorageKey(role, userId);
    const val = await AsyncStorage.getItem(userKey);
    const clean = normalizeAvatarUri(val);
    if (clean) return clean;
    if (val && !clean) {
      await AsyncStorage.removeItem(userKey).catch(() => { });
    }

    if (role === 'Teacher') {
      const legacy = await AsyncStorage.getItem(LEGACY_TEACHER_AVATAR_KEY);
      const cleanLegacy = normalizeAvatarUri(legacy);
      if (cleanLegacy) {
        await AsyncStorage.setItem(userKey, cleanLegacy).catch(() => { });
        return cleanLegacy;
      }
      if (legacy && !cleanLegacy) {
        await AsyncStorage.removeItem(LEGACY_TEACHER_AVATAR_KEY).catch(() => { });
      }
    }
  } catch { }
  return null;
}

export async function saveAvatarLocally(
  role: AvatarPortalRole,
  userId: string | null | undefined,
  uri: string,
  subId?: string | null,
): Promise<boolean> {
  const clean = normalizeAvatarUri(uri);
  if (!clean) return false;
  try {
    const writes: Promise<void>[] = [
      AsyncStorage.setItem(getAvatarStorageKey(role, userId), clean),
    ];
    if (subId) {
      writes.push(AsyncStorage.setItem(getAvatarStorageKey(role, userId, subId), clean));
    }
    if (role === 'Teacher') {
      writes.push(AsyncStorage.setItem(LEGACY_TEACHER_AVATAR_KEY, clean));
    }
    await Promise.all(writes);
    return true;
  } catch {
    return false;
  }
}

export async function removeAvatarLocally(
  role: AvatarPortalRole,
  userId?: string | null,
  subId?: string | null,
): Promise<void> {
  try {
    const removals: Promise<void>[] = [
      AsyncStorage.removeItem(getAvatarStorageKey(role, userId)),
    ];
    if (subId) {
      removals.push(AsyncStorage.removeItem(getAvatarStorageKey(role, userId, subId)));
    }
    if (role === 'Teacher') {
      removals.push(AsyncStorage.removeItem(LEGACY_TEACHER_AVATAR_KEY));
    }
    await Promise.all(removals);
  } catch { }
}

/**
 * Opens Android file/gallery picker with native JPEG avatar compression & permanent app-storage copy,
 * returning a permanent `data:image/jpeg;base64,...` URI (never an expiring `content://` URI)
 * and saving it immediately in AsyncStorage.
 */
export async function pickAndPersistAvatar(
  role: AvatarPortalRole,
  userId?: string | null,
  subId?: string | null,
): Promise<string | null> {
  if (Platform.OS !== 'android' || !ZunaFilePicker?.pickFile) {
    return null;
  }
  const res = await ZunaFilePicker.pickFile({ type: 'image/*', compressAvatar: true });
  if (!res) return null;

  let persistentUri: string | null = null;
  if (isValidPersistentAvatarUri(res.dataUri)) {
    persistentUri = String(res.dataUri).trim();
  } else if (res.base64 && typeof res.base64 === 'string' && res.base64.length > 0) {
    const mime = res.type && String(res.type).startsWith('image/') ? res.type : 'image/jpeg';
    persistentUri = `data:${mime};base64,${res.base64}`;
  } else if (res.filePath && typeof res.filePath === 'string') {
    persistentUri = `file://${res.filePath}`;
  }

  if (!persistentUri || !isValidPersistentAvatarUri(persistentUri)) {
    return null;
  }

  await saveAvatarLocally(role, userId, persistentUri, subId);
  return persistentUri;
}

interface ProfileAvatarProps {
  uri?: string | null;
  initials: string;
  size?: number;
  borderRadius?: number;
  backgroundColor?: string;
  containerStyle?: StyleProp<ViewStyle>;
  textStyle?: StyleProp<TextStyle>;
}

export const ProfileAvatar: React.FC<ProfileAvatarProps> = ({
  uri,
  initials,
  size = 38,
  borderRadius,
  backgroundColor = '#10B981',
  containerStyle,
  textStyle,
}) => {
  const validUri = normalizeAvatarUri(uri);
  const displayInitials = String(initials || '').trim().toUpperCase() || 'U';
  const [imgError, setImgError] = useState(false);
  const [imgLoaded, setImgLoaded] = useState(false);

  useEffect(() => {
    setImgError(false);
    setImgLoaded(false);
    if (!validUri) return;
    let alive = true;
    // Probe image dimensions so empty/corrupt local or remote files fall back cleanly to initials
    if (!validUri.startsWith('data:')) {
      Image.getSize(
        validUri,
        (w, h) => {
          if (alive && (!w || !h)) {
            setImgLoaded(false);
            setImgError(true);
          }
        },
        () => {
          if (alive) {
            setImgLoaded(false);
            setImgError(true);
          }
        },
      );
    }
    return () => {
      alive = false;
    };
  }, [validUri]);

  const radius = borderRadius !== undefined ? borderRadius : size / 2;

  return (
    <View
      style={[
        {
          width: size,
          height: size,
          borderRadius: radius,
          overflow: 'hidden',
          justifyContent: 'center',
          alignItems: 'center',
          backgroundColor,
        },
        containerStyle,
      ]}>
      {(!validUri || imgError || !imgLoaded) && (
        <Text
          style={[
            {
              fontSize: Math.max(11, Math.round(size * 0.36)),
              fontWeight: '800',
              color: '#FFFFFF',
            },
            textStyle,
          ]}>
          {displayInitials}
        </Text>
      )}
      {validUri && !imgError ? (
        <Image
          key={validUri}
          source={{ uri: validUri }}
          style={{
            position: 'absolute',
            top: 0,
            left: 0,
            width: size,
            height: size,
            borderRadius: radius,
            opacity: imgLoaded ? 1 : 0,
          }}
          resizeMode="cover"
          onLoad={(e) => {
            const src = e?.nativeEvent?.source;
            if (src && (src.width === 0 || src.height === 0)) {
              setImgLoaded(false);
              setImgError(true);
              return;
            }
            setImgLoaded(true);
          }}
          onError={() => {
            setImgLoaded(false);
            setImgError(true);
          }}
        />
      ) : null}
    </View>
  );
};
