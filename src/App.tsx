/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { useCallback, useEffect, useState } from 'react';
import type { UserRole } from './types/edu';
import { HomePage } from './components/HomePage';
import { TeacherWorkspace } from './components/teacher/TeacherWorkspace';
import { StudentWorkspace } from './components/student/StudentWorkspace';
import { ParentWorkspace } from './components/parent/ParentWorkspace';
import { OfflineConnectivityBanner, PWAInstallButton } from './components/PWAInstallButton';
import { listQueuedSubmissions, listWorksheetsOffline } from './storage/offlineDb';

export default function App() {
  const [role, setRole] = useState<UserRole>('home');
  const [joinCode, setJoinCode] = useState<string>('');
  const [offlineCount, setOfflineCount] = useState<number>(0);
  const [queuedCount, setQueuedCount] = useState<number>(0);

  const refreshCounts = useCallback(async () => {
    const [ws, q] = await Promise.all([listWorksheetsOffline(), listQueuedSubmissions()]);
    setOfflineCount(ws.length);
    setQueuedCount(q.length);
  }, []);

  useEffect(() => {
    refreshCounts();
    // Support direct QR link opening: /?join=CLASSCODE
    const params = new URLSearchParams(window.location.search);
    const code = params.get('join');
    if (code && /^[A-Za-z0-9]{4,12}$/.test(code.trim())) {
      setJoinCode(code.trim().toUpperCase());
      setRole('student');
    }
  }, [refreshCounts]);

  const navItems: { id: UserRole; label: string }[] = [
    { id: 'home', label: 'Trang chủ' },
    { id: 'teacher', label: 'Giáo viên' },
    { id: 'student', label: 'Học sinh' },
    { id: 'parent', label: 'Phụ huynh' },
  ];

  return (
    <div className="min-h-screen flex flex-col bg-[#F8FAFC] text-slate-900">
      {/* Strict 3-Zone Top Bar Contract */}
      <header className="sticky top-0 z-30 bg-white/95 backdrop-blur-xs border-b border-slate-200">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 h-16 flex items-center justify-between gap-6">
          {/* Zone 1: Single-line Brand Wordmark */}
          <button
            type="button"
            onClick={() => setRole('home')}
            className="font-display text-lg sm:text-xl font-extrabold tracking-tight text-blue-700 whitespace-nowrap shrink-0 cursor-pointer"
          >
            PDF EDU KIDS
          </button>

          {/* Zone 2: Clean Single-Line Navigation Links */}
          <nav className="flex items-center gap-4 sm:gap-7 overflow-x-auto" aria-label="Điều hướng chính">
            {navItems.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => setRole(item.id)}
                className={`text-sm sm:text-base font-medium transition-colors whitespace-nowrap shrink-0 py-1 border-b-2 ${
                  role === item.id
                    ? 'text-blue-700 border-blue-700 font-semibold'
                    : 'text-slate-600 border-transparent hover:text-slate-900 hover:border-slate-300'
                }`}
              >
                {item.label}
              </button>
            ))}
          </nav>

          {/* Zone 3: Single Primary Action (Install PWA) */}
          <div className="hidden sm:flex items-center shrink-0">
            <PWAInstallButton />
          </div>
        </div>
      </header>

      {/* Main Content Area */}
      <main className="flex-1 max-w-7xl w-full mx-auto px-4 sm:px-6 lg:px-8 py-6 sm:py-8">
        {role === 'home' && (
          <HomePage onSelectRole={setRole} offlineWorksheetCount={offlineCount} />
        )}
        {role === 'teacher' && <TeacherWorkspace onLibraryChanged={refreshCounts} />}
        {role === 'student' && (
          <StudentWorkspace initialJoinCode={joinCode} onQueueChanged={refreshCounts} />
        )}
        {role === 'parent' && (
          <ParentWorkspace
            onOpenStudentCorner={(code) => {
              if (code) setJoinCode(code);
              setRole('student');
            }}
          />
        )}
      </main>

      {/* Required Footer */}
      <footer className="border-t border-slate-200 bg-white mt-12">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-6 flex flex-col sm:flex-row items-center justify-between gap-3 text-sm text-slate-600">
          <p className="font-medium text-slate-800 text-center sm:text-left">
            Copyright © 2026 – Phát triển bởi Thầy Hồ Nguyễn Đa Thiện.
          </p>
          <div className="flex items-center gap-4">
            <span className="text-slate-500">PDF EDU KIDS · Tiểu học lớp 1–5</span>
            <div className="sm:hidden">
              <PWAInstallButton />
            </div>
          </div>
        </div>
      </footer>

      <OfflineConnectivityBanner queuedCount={queuedCount} />
    </div>
  );
}
