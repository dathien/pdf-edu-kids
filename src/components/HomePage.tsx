import React, { useState } from 'react';
import { ArrowRight, BookOpen, GraduationCap, Users } from 'lucide-react';
import type { UserRole } from '../types/edu';

interface HomePageProps {
  onSelectRole: (role: UserRole) => void;
  offlineWorksheetCount: number;
}

const ROLE_CARDS: {
  role: UserRole;
  title: string;
  subtitle: string;
  description: string;
  actionLabel: string;
  image: string;
  accentText: string;
  buttonCls: string;
  icon: React.ReactNode;
}[] = [
  {
    role: 'teacher',
    title: 'Góc Giáo Viên',
    subtitle: 'Soạn bài · Giao lớp · Chấm bài',
    description:
      'Tải tài liệu PDF, chọn bài và trang trực quan, nhận diện câu hỏi nhiều ý với 18 dạng tương tác, tạo mã lớp QR, thu bài và xuất PDF đã chấm.',
    actionLabel: 'Vào Góc Giáo Viên',
    image: '/src/assets/images/corner_teacher_1795394162239.jpg',
    accentText: 'text-blue-700',
    buttonCls: 'bg-blue-700 hover:bg-blue-800 text-white',
    icon: <GraduationCap className="w-5 h-5" />,
  },
  {
    role: 'student',
    title: 'Góc Học Sinh',
    subtitle: 'Làm bài · Nghe hướng dẫn · Nộp bài',
    description:
      'Chọn lớp và tên mình không cần email, nghe đọc hướng dẫn tiếng Việt, tương tác nối, kéo thả, tô màu, viết vẽ và tự động lưu ngay cả khi mất mạng.',
    actionLabel: 'Vào Góc Học Sinh',
    image: '/src/assets/images/corner_student_1795394161879.jpg',
    accentText: 'text-emerald-700',
    buttonCls: 'bg-emerald-600 hover:bg-emerald-700 text-white',
    icon: <BookOpen className="w-5 h-5" />,
  },
  {
    role: 'parent',
    title: 'Góc Phụ Huynh',
    subtitle: 'Đồng hành · Theo dõi · Xem kết quả',
    description:
      'Hỗ trợ con mở bài tập nhanh chóng, kiểm tra trạng thái lưu hoặc nộp bài chính xác và xem điểm số, lời nhận xét thầy cô đã công bố.',
    actionLabel: 'Vào Góc Phụ Huynh',
    image: '/src/assets/images/corner_parent_1795394161748.jpg',
    accentText: 'text-amber-700',
    buttonCls: 'bg-amber-600 hover:bg-amber-700 text-white',
    icon: <Users className="w-5 h-5" />,
  },
];

function ImageWithFallback({
  src,
  alt,
  className,
  fallbackTitle,
}: {
  src: string;
  alt: string;
  className: string;
  fallbackTitle: string;
}) {
  const [failed, setFailed] = useState(false);
  if (failed) {
    return (
      <div className={`${className} bg-slate-100 flex items-center justify-center p-6 text-slate-500 font-semibold`}>
        {fallbackTitle}
      </div>
    );
  }
  return (
    <img
      src={src}
      alt={alt}
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
      className={className}
    />
  );
}

export const HomePage: React.FC<HomePageProps> = ({ onSelectRole, offlineWorksheetCount }) => {
  return (
    <div className="space-y-12 sm:space-y-16">
      {/* Hero Split Section */}
      <section className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-stretch pt-2">
        <div className="lg:col-span-6 flex flex-col justify-center space-y-6">
          <div className="space-y-3">
            <p className="text-sm font-semibold text-blue-700">
              Chương trình GDPT 2018 · Tiểu học Lớp 1 – 5
            </p>
            <h1 className="text-3xl sm:text-5xl font-extrabold tracking-tight text-slate-900 leading-[1.15]">
              Biến mọi vở bài tập PDF thành bài học tương tác sinh động
            </h1>
            <p className="text-base sm:text-lg text-slate-600 leading-relaxed max-w-xl">
              Hệ thống tạo, giao, làm và chấm bài tập PDF tương tác dành cho học sinh tiểu học lớp 1–5.
              Giữ nguyên nội dung PDF gốc, hoạt động mượt mà ngay cả khi ngoại tuyến.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-3 pt-1">
            <button
              type="button"
              onClick={() => onSelectRole('teacher')}
              className="min-h-[48px] px-6 py-3 rounded-xl bg-blue-700 hover:bg-blue-800 text-white font-semibold text-base transition-colors inline-flex items-center gap-2 whitespace-nowrap"
            >
              Bắt đầu soạn bài tập
              <ArrowRight className="w-5 h-5" />
            </button>
            <button
              type="button"
              onClick={() => onSelectRole('student')}
              className="min-h-[48px] px-6 py-3 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-slate-900 font-semibold text-base transition-colors whitespace-nowrap"
            >
              Học sinh làm bài ngay
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm text-slate-500 pt-2 border-t border-slate-200">
            <span>Đầy đủ 18 dạng tương tác</span>
            <span aria-hidden="true">·</span>
            <span>Nhận diện câu hỏi nhiều ý</span>
            <span aria-hidden="true">·</span>
            <span>Lưu ngoại tuyến ({offlineWorksheetCount} bài trên máy)</span>
          </div>
        </div>

        <div className="lg:col-span-6">
          <div className="h-full min-h-[260px] rounded-2xl overflow-hidden border border-slate-200 bg-white">
            <ImageWithFallback
              src="/src/assets/images/hero_edu_classroom_1795394161943.jpg"
              alt="Bàn học tiểu học với máy tính bảng hiển thị bài tập tương tác PDF EDU KIDS"
              fallbackTitle="PDF EDU KIDS"
              className="w-full h-full object-cover"
            />
          </div>
        </div>
      </section>

      {/* Three Clear Role Zones */}
      <section className="space-y-6">
        <div className="space-y-1.5">
          <h2 className="text-2xl sm:text-3xl font-bold text-slate-900">
            Chọn không gian làm việc phù hợp
          </h2>
          <p className="text-base text-slate-600">
            Mỗi vai trò được thiết kế giao diện rõ ràng, nút bấm lớn, dễ thao tác trên điện thoại, máy tính bảng và máy tính.
          </p>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
          {ROLE_CARDS.map((card) => (
            <div
              key={card.role}
              className="rounded-2xl bg-white border border-slate-200 overflow-hidden flex flex-col justify-between transition-transform duration-200 hover:-translate-y-0.5"
            >
              <div>
                <div className="aspect-[4/3] w-full overflow-hidden border-b border-slate-100 bg-slate-50">
                  <ImageWithFallback
                    src={card.image}
                    alt={card.title}
                    fallbackTitle={card.title}
                    className="w-full h-full object-cover"
                  />
                </div>
                <div className="p-6 space-y-2.5">
                  <p className={`text-sm font-semibold ${card.accentText}`}>{card.subtitle}</p>
                  <h3 className="text-xl font-bold text-slate-900">{card.title}</h3>
                  <p className="text-base text-slate-600 leading-relaxed">{card.description}</p>
                </div>
              </div>

              <div className="px-6 pb-6">
                <button
                  type="button"
                  onClick={() => onSelectRole(card.role)}
                  className={`w-full min-h-[48px] px-4 py-3 rounded-xl font-semibold text-base transition-colors inline-flex items-center justify-center gap-2 ${card.buttonCls}`}
                >
                  {card.icon}
                  <span>{card.actionLabel}</span>
                </button>
              </div>
            </div>
          ))}
        </div>
      </section>

      {/* Capabilities Summary Strip */}
      <section className="rounded-2xl border border-slate-200 bg-white p-6 sm:p-8">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-6">
          <div className="space-y-1.5">
            <p className="font-mono-tabular text-2xl font-bold text-blue-700">18 dạng</p>
            <h3 className="text-base font-bold text-slate-900">Tương tác trực quan</h3>
            <p className="text-sm text-slate-600">
              Trắc nghiệm 1/nhiều đáp án, nối SVG, kéo thả dnd-kit, bảng biểu, khoanh tròn, tô màu và vẽ sơ đồ.
            </p>
          </div>
          <div className="space-y-1.5">
            <p className="font-mono-tabular text-2xl font-bold text-emerald-700">5 bước</p>
            <h3 className="text-base font-bold text-slate-900">Tạo bài từ PDF gốc</h3>
            <p className="text-sm text-slate-600">
              Tải PDF, chọn trang bằng hình thu nhỏ, nhận diện câu hỏi nhiều ý, xem thử và giao bài ngay.
            </p>
          </div>
          <div className="space-y-1.5">
            <p className="font-mono-tabular text-2xl font-bold text-amber-700">Offline-first</p>
            <h3 className="text-base font-bold text-slate-900">An toàn khi mất mạng</h3>
            <p className="text-sm text-slate-600">
              Lưu tài liệu PDF và bài làm trong IndexedDB, tự động xếp hàng chờ gửi khi có mạng trở lại.
            </p>
          </div>
          <div className="space-y-1.5">
            <p className="font-mono-tabular text-2xl font-bold text-slate-900">Lớp 1 – 5</p>
            <h3 className="text-base font-bold text-slate-900">Toàn bộ môn học GDPT 2018</h3>
            <p className="text-sm text-slate-600">
              Hỗ trợ Toán, Tiếng Việt, Tiếng Anh, Khoa học, Lịch sử &amp; Địa lí, Tin học và mọi tài liệu PDF tiểu học.
            </p>
          </div>
        </div>
      </section>
    </div>
  );
};
