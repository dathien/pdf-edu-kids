import { useCallback, useEffect, useRef, useState } from 'react';
import { detectGarbledVietnameseText } from '../pdf/pdfParser';

export function useSpeechVN() {
  const isSupported = typeof window !== 'undefined' && 'speechSynthesis' in window;
  const [isSpeaking, setIsSpeaking] = useState(false);
  const [hasVietnameseVoice, setHasVietnameseVoice] = useState(false);
  const [voiceError, setVoiceError] = useState<string | null>(null);
  const lastTextRef = useRef<string>('');

  const pickVietnameseVoice = useCallback((): SpeechSynthesisVoice | null => {
    if (!isSupported) return null;
    const voices = window.speechSynthesis.getVoices();
    const vi =
      voices.find((v) => v.lang.toLowerCase() === 'vi-vn') ||
      voices.find((v) => v.lang.toLowerCase().startsWith('vi-vn')) ||
      voices.find((v) => v.lang.toLowerCase().startsWith('vi')) ||
      voices.find((v) => /vietnamese|tiếng việt/i.test(v.name)) ||
      null;
    setHasVietnameseVoice(Boolean(vi));
    return vi;
  }, [isSupported]);

  useEffect(() => {
    if (!isSupported) return;
    pickVietnameseVoice();
    const handleVoicesChanged = () => {
      const v = pickVietnameseVoice();
      if (v) setVoiceError(null);
    };
    window.speechSynthesis.addEventListener?.('voiceschanged', handleVoicesChanged);
    window.speechSynthesis.onvoiceschanged = handleVoicesChanged;
    return () => {
      window.speechSynthesis.removeEventListener?.('voiceschanged', handleVoicesChanged);
      window.speechSynthesis.cancel();
    };
  }, [isSupported, pickVietnameseVoice]);

  const stop = useCallback(() => {
    if (!isSupported) return;
    window.speechSynthesis.cancel();
    setIsSpeaking(false);
  }, [isSupported]);

  const clearVoiceError = useCallback(() => {
    setVoiceError(null);
  }, []);

  const speak = useCallback(
    (text: string) => {
      if (!isSupported) {
        setVoiceError('Trình duyệt hiện tại không hỗ trợ đọc giọng nói tiếng Việt.');
        return;
      }
      const clean = text.normalize('NFC').replace(/\s+/g, ' ').trim();
      if (!clean) return;

      // Never read garbled Vietnamese diacritic characters aloud
      const garbled = detectGarbledVietnameseText(clean);
      if (garbled.isGarbled) {
        setVoiceError(
          `Không thể đọc vì nội dung còn ký tự lỗi dấu tiếng Việt ("${garbled.sample || '...'}"). Giáo viên cần sửa chính tả tiếng Việt trước khi đọc.`
        );
        return;
      }

      const viVoice = pickVietnameseVoice();
      if (!viVoice) {
        // Strictly refuse to fall back to an English voice
        window.speechSynthesis.cancel();
        setIsSpeaking(false);
        setVoiceError(
          'Thiết bị hoặc trình duyệt này chưa cài đặt giọng đọc tiếng Việt (vi-VN). Hệ thống không chuyển sang giọng tiếng Anh để tránh đọc sai phát âm.'
        );
        return;
      }

      setVoiceError(null);
      window.speechSynthesis.cancel();
      lastTextRef.current = clean;
      const utterance = new SpeechSynthesisUtterance(clean);
      utterance.lang = 'vi-VN';
      utterance.voice = viVoice;
      utterance.rate = 0.94; // Clear, child-friendly pace
      utterance.pitch = 1.02;
      utterance.onstart = () => setIsSpeaking(true);
      utterance.onend = () => setIsSpeaking(false);
      utterance.onerror = () => setIsSpeaking(false);
      window.speechSynthesis.speak(utterance);
    },
    [isSupported, pickVietnameseVoice]
  );

  const replay = useCallback(() => {
    if (lastTextRef.current) {
      speak(lastTextRef.current);
    }
  }, [speak]);

  return {
    isSupported,
    isSpeaking,
    hasVietnameseVoice,
    voiceError,
    clearVoiceError,
    speak,
    replay,
    stop,
  };
}
