import React, { useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Dimensions,
  Image,
  Modal,
  NativeModules,
  Platform,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import Ionicons from 'react-native-vector-icons/Ionicons';
import { BASE_URL } from './api';

const { ZunaFilePicker } = NativeModules;

const BASE64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

function bytesToBase64(bytes: Uint8Array): string {
  let out = '';
  const len = bytes.length;
  let i = 0;
  while (i < len) {
    const b1 = bytes[i++];
    if (i === len) {
      out += BASE64_CHARS.charAt(b1 >> 2);
      out += BASE64_CHARS.charAt((b1 & 0x3) << 4);
      out += '==';
      break;
    }
    const b2 = bytes[i++];
    if (i === len) {
      out += BASE64_CHARS.charAt(b1 >> 2);
      out += BASE64_CHARS.charAt(((b1 & 0x3) << 4) | ((b2 & 0xf0) >> 4));
      out += BASE64_CHARS.charAt((b2 & 0xf) << 2);
      out += '=';
      break;
    }
    const b3 = bytes[i++];
    out += BASE64_CHARS.charAt(b1 >> 2);
    out += BASE64_CHARS.charAt(((b1 & 0x3) << 4) | ((b2 & 0xf0) >> 4));
    out += BASE64_CHARS.charAt(((b2 & 0xf) << 2) | ((b3 & 0xc0) >> 6));
    out += BASE64_CHARS.charAt(b3 & 0x3f);
  }
  return out;
}

const MIME_TO_EXT: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif',
};

const EXT_TO_MIME: Record<string, string> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  gif: 'image/gif',
};

/**
 * Resolves any data URI or relative/remote media URL and saves it to Android Downloads.
 */
export async function downloadImageToDevice(
  rawUrl: string,
  title?: string,
  onToast?: (msg: string) => void
): Promise<boolean> {
  if (!rawUrl || !rawUrl.trim()) {
    onToast?.('No image source available to download.');
    return false;
  }

  let source = rawUrl.trim();
  if (source.startsWith('/')) {
    source = `${BASE_URL}${source}`;
  }

  try {
    let mimeType = 'image/jpeg';
    let base64Payload = '';

    if (source.startsWith('data:')) {
      const commaIdx = source.indexOf(',');
      if (commaIdx === -1) {
        throw new Error('Invalid image data format.');
      }
      const header = source.slice(5, commaIdx).toLowerCase();
      const mimePart = header.split(';')[0].trim();
      if (mimePart) mimeType = mimePart;
      base64Payload = source.slice(commaIdx + 1).replace(/\s/g, '');
    } else if (source.startsWith('http://') || source.startsWith('https://')) {
      const response = await fetch(source);
      if (!response.ok) {
        throw new Error(`Download failed (HTTP ${response.status}).`);
      }
      const headerMime = (response.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
      if (headerMime && headerMime.startsWith('image/')) {
        mimeType = headerMime;
      } else {
        const extMatch = source.split('?')[0].match(/\.([a-z0-9]+)$/i);
        if (extMatch && EXT_TO_MIME[extMatch[1].toLowerCase()]) {
          mimeType = EXT_TO_MIME[extMatch[1].toLowerCase()];
        }
      }
      const buf = await response.arrayBuffer();
      base64Payload = bytesToBase64(new Uint8Array(buf));
    } else {
      throw new Error('Unsupported image URL.');
    }

    if (!base64Payload) {
      throw new Error('Image data is empty.');
    }

    const ext = MIME_TO_EXT[mimeType] || 'jpg';
    const cleanBase = (title || 'Zuna_Image')
      .replace(/\.[a-z0-9]{2,5}$/i, '')
      .replace(/[^a-z0-9_-]+/gi, '_')
      .slice(0, 36);
    const fileName = `${cleanBase || 'Zuna_Image'}_${Date.now()}.${ext}`;

    if (Platform.OS === 'android' && ZunaFilePicker) {
      if (typeof ZunaFilePicker.downloadFile === 'function') {
        await ZunaFilePicker.downloadFile(fileName, mimeType, base64Payload);
      } else if (typeof ZunaFilePicker.saveAndOpenFile === 'function') {
        await ZunaFilePicker.saveAndOpenFile(fileName, mimeType, base64Payload);
      } else {
        throw new Error('Download bridge is unavailable.');
      }
      onToast?.(`Saved to Downloads: ${fileName}`);
      return true;
    }

    onToast?.('Image downloaded.');
    return true;
  } catch (err: any) {
    onToast?.(err?.message || 'Failed to download image.');
    return false;
  }
}

/**
 * Renders an image fitted cleanly to its natural aspect ratio inside its container
 * so portrait, square, and landscape pictures never crop or overflow bubble bounds.
 */
export const FitMediaImage: React.FC<{
  uri: string;
  maxWidth?: number;
  maxHeight?: number;
  borderRadius?: number;
  style?: any;
}> = ({ uri, maxWidth = 216, maxHeight = 250, borderRadius = 12, style }) => {
  const [ratio, setRatio] = useState<number>(1);

  useEffect(() => {
    let mounted = true;
    if (!uri) return;
    Image.getSize(
      uri,
      (w, h) => {
        if (mounted && w > 0 && h > 0) {
          setRatio(w / h);
        }
      },
      () => {}
    );
    return () => {
      mounted = false;
    };
  }, [uri]);

  const safeRatio = Math.max(0.55, Math.min(2.4, ratio || 1));
  const computedHeight = Math.min(maxHeight, Math.max(96, Math.round(maxWidth / safeRatio)));

  return (
    <View
      style={[
        {
          width: maxWidth,
          maxWidth: '100%',
          height: computedHeight,
          borderRadius,
          overflow: 'hidden',
          backgroundColor: 'rgba(15, 23, 42, 0.06)',
          alignItems: 'center',
          justifyContent: 'center',
        },
        style,
      ]}>
      <Image
        source={{ uri }}
        style={{ width: '100%', height: '100%' }}
        resizeMode="contain"
        onLoad={(e: any) => {
          const src = e?.nativeEvent?.source;
          if (src?.width > 0 && src?.height > 0) {
            setRatio(src.width / src.height);
          }
        }}
      />
    </View>
  );
};

/**
 * Full-screen lightbox modal matching Web Image Preview with Download + Close controls.
 */
export const MediaImagePreviewModal: React.FC<{
  visible: boolean;
  url?: string | null;
  title?: string;
  onClose: () => void;
  showToast?: (msg: string) => void;
}> = ({ visible, url, title, onClose, showToast }) => {
  const [downloading, setDownloading] = useState(false);

  if (!visible || !url) return null;

  const { width, height } = Dimensions.get('window');

  const handleDownload = async () => {
    if (downloading || !url) return;
    setDownloading(true);
    try {
      await downloadImageToDevice(url, title || 'Chat_Photo', showToast);
    } finally {
      setDownloading(false);
    }
  };

  return (
    <Modal visible={true} transparent animationType="fade" onRequestClose={onClose}>
      <View style={styles.backdrop}>
        <TouchableOpacity style={StyleSheet.absoluteFill} activeOpacity={1} onPress={onClose} />

        {/* Top-Right Action Pills: Download + Close (Exact Web Lightbox Parity) */}
        <View style={styles.topActionBar}>
          <TouchableOpacity
            style={styles.circleActionBtn}
            onPress={handleDownload}
            disabled={downloading}
            activeOpacity={0.8}
            accessibilityLabel="Download image">
            {downloading ? (
              <ActivityIndicator size="small" color="#FFFFFF" />
            ) : (
              <Ionicons name="download-outline" size={20} color="#FFFFFF" />
            )}
          </TouchableOpacity>

          <TouchableOpacity
            style={styles.circleActionBtn}
            onPress={onClose}
            activeOpacity={0.8}
            accessibilityLabel="Close image preview">
            <Ionicons name="close" size={22} color="#FFFFFF" />
          </TouchableOpacity>
        </View>

        <View style={styles.imageStage} pointerEvents="box-none">
          <Image
            source={{ uri: url }}
            style={{
              width: width - 32,
              height: height * 0.72,
              borderRadius: 16,
            }}
            resizeMode="contain"
          />
          {title ? (
            <Text style={styles.captionText} numberOfLines={1}>
              {title}
            </Text>
          ) : null}
        </View>
      </View>
    </Modal>
  );
};

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(15, 23, 42, 0.94)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: 16,
  },
  topActionBar: {
    position: 'absolute',
    top: Platform.OS === 'ios' ? 48 : 36,
    right: 18,
    zIndex: 20,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  circleActionBtn: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: 'rgba(255, 255, 255, 0.16)',
    borderWidth: 1,
    borderColor: 'rgba(255, 255, 255, 0.22)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  imageStage: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  captionText: {
    marginTop: 12,
    fontSize: 12,
    fontWeight: '600',
    color: 'rgba(248, 250, 252, 0.8)',
    maxWidth: 260,
  },
});
