import React, { useState } from 'react';
import { Download, Smartphone, WifiOff, X } from 'lucide-react';
import { useOnlineStatus, usePWAInstall } from '../hooks/usePWAInstall';

export const PWAInstallButton: React.FC = () => {
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [showGuide, setShowGuide] = useState(false);

  if (isInstalled) return null;

  const handleClick = async () => {
    if (isInstallable) {
      await install();
    } else {
      setShowGuide(true);
    }
  };

  return (
    <>
      <button
        type="button"
        onClick={handleClick}
        className="inline-flex items-center gap-2 px-3.5 py-2 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-sm font-medium text-slate-800 transition-colors whitespace-nowrap shrink-0"
      >
        <Download className="w-4 h-4 text-blue-700" />
        Cài đặt ứng dụng
      </button>

      {showGuide && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="pwa-guide-title"
        >
          <div className="w-full max-w-md rounded-2xl bg-white border border-slate-200 p-6 shadow-xl space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <Smartphone className="w-6 h-6 text-blue-700 shrink-0" />
                <h3 id="pwa-guide-title" className="text-lg font-bold text-slate-900">
                  Cài đặt PDF EDU KIDS lên thiết bị
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setShowGuide(false)}
                className="p-1.5 rounded-lg text-slate-500 hover:bg-slate-100"
                aria-label="Đóng"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {isIOS ? (
              <div className="space-y-2.5 text-base text-slate-700">
                <p>Trên iPhone hoặc iPad (trình duyệt Safari):</p>
                <ol className="list-decimal pl-5 space-y-1.5">
                  <li>
                    Nhấn nút <strong>Chia sẻ (Share)</strong> ở thanh công cụ Safari.
                  </li>
                  <li>
                    Cuộn xuống và chọn <strong>Thêm vào Màn hình chính (Add to Home Screen)</strong>.
                  </li>
                  <li>
                    Nhấn <strong>Thêm</strong> để sử dụng ngay cả khi không có Internet.
                  </li>
                </ol>
              </div>
            ) : (
              <div className="space-y-2.5 text-base text-slate-700">
                <p>Hướng dẫn cài đặt thủ công khi trình duyệt không hiện hộp thoại tự động:</p>
                <ul className="list-disc pl-5 space-y-1.5">
                  <li>
                    <strong>Windows / macOS (Chrome, Edge):</strong> Nhấn biểu tượng cài đặt ở góc phải thanh địa chỉ hoặc vào Menu trình duyệt → <em>Cài đặt PDF EDU KIDS</em>.
                  </li>
                  <li>
                    <strong>Android (Chrome):</strong> Nhấn biểu tượng 3 chấm góc trên phải → <em>Cài đặt ứng dụng</em> hoặc <em>Thêm vào màn hình chính</em>.
                  </li>
                </ul>
              </div>
            )}

            <p className="text-sm text-slate-500">
              Sau khi cài đặt và tải tài liệu, các chức năng làm bài, lưu nháp và xuất PDF hoạt động bình thường khi ngoại tuyến.
            </p>

            <button
              type="button"
              onClick={() => setShowGuide(false)}
              className="w-full py-2.5 rounded-xl bg-blue-700 hover:bg-blue-800 text-white font-semibold text-base"
            >
              Đã hiểu
            </button>
          </div>
        </div>
      )}
    </>
  );
};

export const OfflineConnectivityBanner: React.FC<{ queuedCount?: number }> = ({ queuedCount = 0 }) => {
  const isOnline = useOnlineStatus();

  if (isOnline && queuedCount === 0) return null;

  return (
    <div className="fixed bottom-4 left-4 z-40 max-w-md rounded-xl border border-amber-300 bg-amber-50 px-4 py-2.5 shadow-md flex items-center gap-2.5 text-sm font-medium text-amber-950">
      <WifiOff className="w-4 h-4 text-amber-700 shrink-0" />
      <span>
        {!isOnline
          ? 'Đang ở chế độ ngoại tuyến (Offline) — Dữ liệu bài làm được tự động lưu an toàn trên máy.'
          : `Có ${queuedCount} bài làm đang chờ đồng bộ lên máy chủ.`}
      </span>
    </div>
  );
};
