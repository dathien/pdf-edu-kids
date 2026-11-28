import React, { useEffect, useRef, useState } from 'react';
import { EditorContent, useEditor } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import TextAlign from '@tiptap/extension-text-align';
import Superscript from '@tiptap/extension-superscript';
import Subscript from '@tiptap/extension-subscript';
import Image from '@tiptap/extension-image';
import { Table } from '@tiptap/extension-table';
import TableRow from '@tiptap/extension-table-row';
import TableCell from '@tiptap/extension-table-cell';
import TableHeader from '@tiptap/extension-table-header';
import {
  AlignCenter,
  AlignLeft,
  AlignRight,
  Bold,
  Calculator,
  ChevronDown,
  ImagePlus,
  Italic,
  List,
  ListOrdered,
  MoreHorizontal,
  Redo2,
  Subscript as SubscriptIcon,
  Superscript as SuperscriptIcon,
  Table as TableIcon,
  Trash2,
  Underline as UnderlineIcon,
  Undo2,
} from 'lucide-react';
import { plainTextToRichHtml, richHtmlToPlainText, sanitizeRichHtml } from '../../utils/sanitizeHtml';

const MATH_SYMBOLS = [
  '+',
  '−',
  '×',
  '÷',
  '=',
  '≠',
  '<',
  '>',
  '≤',
  '≥',
  '°',
  '✓',
  '✗',
  '□',
  '○',
  '△',
  '→',
  '½',
  '⅓',
  '¼',
  '¾',
  'cm²',
  'dm²',
  'm²',
  '…',
];

const MAX_IMAGE_BYTES = 2 * 1024 * 1024; // 2MB safe limit for offline IndexedDB + JSON

export interface RichTextEditorProps {
  /** HTML content (sanitized) */
  htmlValue?: string;
  /** Plain text fallback when htmlValue is absent */
  plainFallback?: string;
  /** Called whenever teacher edits content; delivers sanitized HTML and NFC plain text */
  onChange: (nextHtml: string, nextPlain: string) => void;
  placeholder?: string;
  compact?: boolean;
  /** Key that forces content sync when switching between questions/options */
  editorKey?: string;
}

export const RichTextEditor: React.FC<RichTextEditorProps> = ({
  htmlValue,
  plainFallback = '',
  onChange,
  placeholder = 'Nhập nội dung tiếng Việt có dấu...',
  compact = false,
  editorKey,
}) => {
  const initialHtml = sanitizeRichHtml(
    htmlValue && htmlValue.trim().length > 0 ? htmlValue : plainTextToRichHtml(plainFallback)
  );

  const [showMathMenu, setShowMathMenu] = useState(false);
  const [showMoreMenu, setShowMoreMenu] = useState(false);
  const [fracNum, setFracNum] = useState('1');
  const [fracDen, setFracDen] = useState('2');
  const [imageError, setImageError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const lastEmittedHtmlRef = useRef<string>(initialHtml);

  const editor = useEditor({
    extensions: [
      StarterKit.configure({
        heading: false,
        code: false,
        codeBlock: false,
        link: false,
      }),
      TextAlign.configure({
        types: ['paragraph'],
      }),
      Superscript,
      Subscript,
      Image.configure({
        inline: false,
        allowBase64: true,
      }),
      Table.configure({
        resizable: false,
      }),
      TableRow,
      TableHeader,
      TableCell,
    ],
    content: initialHtml,
    editorProps: {
      attributes: {
        class: `edu-richtext focus:outline-none text-base text-slate-900 leading-relaxed ${
          compact ? 'min-h-[56px] px-3 py-2' : 'min-h-[96px] px-3.5 py-2.5'
        }`,
        spellcheck: 'true',
      },
    },
    onUpdate: ({ editor: ed }) => {
      const rawHtml = ed.getHTML();
      const safeHtml = sanitizeRichHtml(rawHtml);
      const plain = richHtmlToPlainText(safeHtml);
      lastEmittedHtmlRef.current = safeHtml;
      onChange(safeHtml, plain);
    },
  });

  // Sync when switching question OR when OCR/external update replaces htmlValue
  useEffect(() => {
    if (!editor) return;
    const targetHtml = sanitizeRichHtml(
      htmlValue && htmlValue.trim().length > 0 ? htmlValue : plainTextToRichHtml(plainFallback)
    );
    if (targetHtml !== lastEmittedHtmlRef.current && targetHtml !== sanitizeRichHtml(editor.getHTML())) {
      lastEmittedHtmlRef.current = targetHtml;
      editor.commands.setContent(targetHtml, { emitUpdate: false });
    }
  }, [editor, editorKey, htmlValue, plainFallback]);

  const handleImageFile = (file: File) => {
    setImageError(null);
    if (!/^image\/(png|jpeg|jpg|gif|webp)$/i.test(file.type)) {
      setImageError('Chỉ hỗ trợ ảnh định dạng PNG, JPG, GIF hoặc WebP.');
      return;
    }
    if (file.size > MAX_IMAGE_BYTES) {
      setImageError('Ảnh vượt quá 2MB. Vui lòng chọn ảnh nhẹ hơn.');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = typeof reader.result === 'string' ? reader.result : '';
      if (dataUrl && editor) {
        editor.chain().focus().setImage({ src: dataUrl, alt: file.name }).run();
      }
    };
    reader.readAsDataURL(file);
  };

  const insertFraction = () => {
    if (!editor) return;
    const n = fracNum.trim() || '1';
    const d = fracDen.trim() || '2';
    const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    editor
      .chain()
      .focus()
      .insertContent(`<sup>${esc(n)}</sup>⁄<sub>${esc(d)}</sub> `)
      .run();
    setShowMathMenu(false);
  };

  if (!editor) {
    return (
      <div className="rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-base text-slate-400">
        Đang khởi tạo trình biên soạn...
      </div>
    );
  }

  const btnClass = (active: boolean) =>
    `min-w-[34px] h-8 px-2 rounded-lg border text-sm transition-colors inline-flex items-center justify-center ${
      active
        ? 'bg-blue-700 border-blue-700 text-white'
        : 'bg-white border-transparent text-slate-700 hover:bg-slate-200/70'
    }`;

  const isInTable = editor.isActive('table');
  const isEmpty = editor.isEmpty;

  return (
    <div className="rounded-xl border border-slate-300 bg-white focus-within:border-blue-600 focus-within:ring-2 focus-within:ring-blue-100 transition-all">
      {/* Streamlined 7-tool Primary Toolbar + "Công cụ khác" overflow menu */}
      <div className="flex flex-wrap items-center gap-1 px-2 py-1.5 bg-slate-50 border-b border-slate-200 rounded-t-xl relative">
        <button
          type="button"
          onClick={() => editor.chain().focus().toggleBold().run()}
          className={btnClass(editor.isActive('bold'))}
          title="In đậm (Ctrl+B)"
          aria-label="In đậm"
        >
          <Bold className="w-4 h-4" />
        </button>
        <button
          type="button"
          onClick={() => editor.chain().focus().toggleItalic().run()}
          className={btnClass(editor.isActive('italic'))}
          title="In nghiêng (Ctrl+I)"
          aria-label="In nghiêng"
        >
          <Italic className="w-4 h-4" />
        </button>
        <button
          type="button"
          onClick={() => editor.chain().focus().toggleUnderline().run()}
          className={btnClass(editor.isActive('underline'))}
          title="Gạch chân (Ctrl+U)"
          aria-label="Gạch chân"
        >
          <UnderlineIcon className="w-4 h-4" />
        </button>

        <span className="w-px h-5 bg-slate-300 mx-0.5" aria-hidden="true" />

        {/* Image Upload */}
        <input
          ref={fileInputRef}
          type="file"
          accept="image/png,image/jpeg,image/webp,image/gif"
          className="hidden"
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) handleImageFile(f);
            e.target.value = '';
          }}
        />
        <button
          type="button"
          onClick={() => fileInputRef.current?.click()}
          className={btnClass(false)}
          title="Chèn hình ảnh từ máy tính"
          aria-label="Chèn hình ảnh"
        >
          <ImagePlus className="w-4 h-4" />
        </button>

        {/* Primary Math & Symbols Popover */}
        <div className="relative">
          <button
            type="button"
            onClick={() => {
              setShowMathMenu((v) => !v);
              setShowMoreMenu(false);
            }}
            className={`h-8 px-2.5 rounded-lg text-xs font-semibold inline-flex items-center gap-1 whitespace-nowrap ${
              showMathMenu
                ? 'bg-blue-700 text-white'
                : 'bg-white text-slate-700 border border-slate-200 hover:bg-slate-100'
            }`}
            title="Chèn phép tính, phân số và ký hiệu Toán tiểu học"
          >
            <Calculator className="w-3.5 h-3.5" />
            Toán &amp; Ký hiệu
          </button>

          {showMathMenu && (
            <div className="absolute left-0 top-full mt-1.5 z-40 w-72 rounded-xl border border-slate-200 bg-white shadow-lg p-3 space-y-3">
              <div className="space-y-1.5">
                <p className="text-xs font-semibold text-slate-600">Ký hiệu &amp; Phép tính tiểu học:</p>
                <div className="grid grid-cols-6 gap-1">
                  {MATH_SYMBOLS.map((sym) => (
                    <button
                      key={sym}
                      type="button"
                      onClick={() => {
                        editor.chain().focus().insertContent(sym).run();
                      }}
                      className="h-8 rounded-lg border border-slate-200 bg-slate-50 hover:bg-blue-50 hover:border-blue-400 text-sm font-semibold text-slate-800"
                    >
                      {sym}
                    </button>
                  ))}
                </div>
              </div>

              <div className="pt-2 border-t border-slate-100 space-y-2">
                <p className="text-xs font-semibold text-slate-600">Chèn phân số:</p>
                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    value={fracNum}
                    onChange={(e) => setFracNum(e.target.value)}
                    placeholder="Tử số"
                    className="w-16 px-2 py-1 rounded-lg border border-slate-300 text-sm text-center"
                    aria-label="Tử số"
                  />
                  <span className="font-bold text-slate-500">/</span>
                  <input
                    type="text"
                    value={fracDen}
                    onChange={(e) => setFracDen(e.target.value)}
                    placeholder="Mẫu số"
                    className="w-16 px-2 py-1 rounded-lg border border-slate-300 text-sm text-center"
                    aria-label="Mẫu số"
                  />
                  <button
                    type="button"
                    onClick={insertFraction}
                    className="flex-1 px-2.5 py-1.5 rounded-lg bg-blue-700 hover:bg-blue-800 text-white text-xs font-semibold whitespace-nowrap"
                  >
                    Chèn
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>

        <span className="w-px h-5 bg-slate-300 mx-0.5" aria-hidden="true" />

        <button
          type="button"
          onClick={() => editor.chain().focus().undo().run()}
          disabled={!editor.can().undo()}
          className={`${btnClass(false)} disabled:opacity-35`}
          title="Hoàn tác (Ctrl+Z)"
          aria-label="Hoàn tác soạn thảo"
        >
          <Undo2 className="w-4 h-4" />
        </button>
        <button
          type="button"
          onClick={() => editor.chain().focus().redo().run()}
          disabled={!editor.can().redo()}
          className={`${btnClass(false)} disabled:opacity-35`}
          title="Làm lại (Ctrl+Y)"
          aria-label="Làm lại soạn thảo"
        >
          <Redo2 className="w-4 h-4" />
        </button>

        {/* Advanced formatting overflow ("Công cụ khác") */}
        <div className="relative ml-auto">
          <button
            type="button"
            onClick={() => {
              setShowMoreMenu((v) => !v);
              setShowMathMenu(false);
            }}
            className={`h-8 px-2.5 rounded-lg text-xs font-semibold inline-flex items-center gap-1 whitespace-nowrap ${
              showMoreMenu || isInTable
                ? 'bg-slate-800 text-white'
                : 'bg-white text-slate-700 border border-slate-200 hover:bg-slate-100'
            }`}
            title="Căn lề, danh sách, chỉ số trên/dưới và chèn bảng"
          >
            <MoreHorizontal className="w-3.5 h-3.5" />
            Công cụ khác
            <ChevronDown className="w-3 h-3" />
          </button>

          {showMoreMenu && (
            <div className="absolute right-0 top-full mt-1.5 z-40 w-64 rounded-xl border border-slate-200 bg-white shadow-lg p-3 space-y-3 text-sm">
              {/* Alignment */}
              {!compact && (
                <div className="space-y-1">
                  <p className="text-xs font-semibold text-slate-500">Căn lề đoạn văn</p>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => {
                        editor.chain().focus().setTextAlign('left').run();
                        setShowMoreMenu(false);
                      }}
                      className={`flex-1 py-1.5 rounded-lg border text-xs font-medium inline-flex items-center justify-center gap-1 ${
                        editor.isActive({ textAlign: 'left' })
                          ? 'bg-blue-50 border-blue-400 text-blue-800'
                          : 'border-slate-200 text-slate-700 hover:bg-slate-50'
                      }`}
                    >
                      <AlignLeft className="w-3.5 h-3.5" /> Trái
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        editor.chain().focus().setTextAlign('center').run();
                        setShowMoreMenu(false);
                      }}
                      className={`flex-1 py-1.5 rounded-lg border text-xs font-medium inline-flex items-center justify-center gap-1 ${
                        editor.isActive({ textAlign: 'center' })
                          ? 'bg-blue-50 border-blue-400 text-blue-800'
                          : 'border-slate-200 text-slate-700 hover:bg-slate-50'
                      }`}
                    >
                      <AlignCenter className="w-3.5 h-3.5" /> Giữa
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        editor.chain().focus().setTextAlign('right').run();
                        setShowMoreMenu(false);
                      }}
                      className={`flex-1 py-1.5 rounded-lg border text-xs font-medium inline-flex items-center justify-center gap-1 ${
                        editor.isActive({ textAlign: 'right' })
                          ? 'bg-blue-50 border-blue-400 text-blue-800'
                          : 'border-slate-200 text-slate-700 hover:bg-slate-50'
                      }`}
                    >
                      <AlignRight className="w-3.5 h-3.5" /> Phải
                    </button>
                  </div>
                </div>
              )}

              {/* Lists & Sub/Superscript */}
              <div className="space-y-1">
                <p className="text-xs font-semibold text-slate-500">Danh sách &amp; Chỉ số</p>
                <div className="grid grid-cols-2 gap-1.5">
                  {!compact && (
                    <>
                      <button
                        type="button"
                        onClick={() => {
                          editor.chain().focus().toggleBulletList().run();
                          setShowMoreMenu(false);
                        }}
                        className={`px-2.5 py-1.5 rounded-lg border text-xs font-medium inline-flex items-center gap-1.5 ${
                          editor.isActive('bulletList')
                            ? 'bg-blue-50 border-blue-400 text-blue-800'
                            : 'border-slate-200 text-slate-700 hover:bg-slate-50'
                        }`}
                      >
                        <List className="w-3.5 h-3.5" /> Gạch đầu dòng
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          editor.chain().focus().toggleOrderedList().run();
                          setShowMoreMenu(false);
                        }}
                        className={`px-2.5 py-1.5 rounded-lg border text-xs font-medium inline-flex items-center gap-1.5 ${
                          editor.isActive('orderedList')
                            ? 'bg-blue-50 border-blue-400 text-blue-800'
                            : 'border-slate-200 text-slate-700 hover:bg-slate-50'
                        }`}
                      >
                        <ListOrdered className="w-3.5 h-3.5" /> Đánh số
                      </button>
                    </>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      editor.chain().focus().toggleSuperscript().run();
                      setShowMoreMenu(false);
                    }}
                    className={`px-2.5 py-1.5 rounded-lg border text-xs font-medium inline-flex items-center gap-1.5 ${
                      editor.isActive('superscript')
                        ? 'bg-blue-50 border-blue-400 text-blue-800'
                        : 'border-slate-200 text-slate-700 hover:bg-slate-50'
                    }`}
                  >
                    <SuperscriptIcon className="w-3.5 h-3.5" /> Chỉ số trên
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      editor.chain().focus().toggleSubscript().run();
                      setShowMoreMenu(false);
                    }}
                    className={`px-2.5 py-1.5 rounded-lg border text-xs font-medium inline-flex items-center gap-1.5 ${
                      editor.isActive('subscript')
                        ? 'bg-blue-50 border-blue-400 text-blue-800'
                        : 'border-slate-200 text-slate-700 hover:bg-slate-50'
                    }`}
                  >
                    <SubscriptIcon className="w-3.5 h-3.5" /> Chỉ số dưới
                  </button>
                </div>
              </div>

              {/* Table tools */}
              {!compact && (
                <div className="pt-2 border-t border-slate-100 space-y-1">
                  <p className="text-xs font-semibold text-slate-500 inline-flex items-center gap-1">
                    <TableIcon className="w-3.5 h-3.5" /> Bảng biểu
                  </p>
                  <div className="grid grid-cols-2 gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        editor.chain().focus().insertTable({ rows: 2, cols: 2, withHeaderRow: true }).run();
                        setShowMoreMenu(false);
                      }}
                      className="px-2.5 py-1.5 rounded-lg border border-slate-200 text-xs font-medium text-slate-700 hover:bg-slate-50"
                    >
                      Chèn bảng 2 × 2
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        editor.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run();
                        setShowMoreMenu(false);
                      }}
                      className="px-2.5 py-1.5 rounded-lg border border-slate-200 text-xs font-medium text-slate-700 hover:bg-slate-50"
                    >
                      Chèn bảng 3 × 3
                    </button>
                  </div>
                  {isInTable && (
                    <div className="flex flex-wrap gap-1 pt-1">
                      <button
                        type="button"
                        onClick={() => {
                          editor.chain().focus().addRowAfter().run();
                          setShowMoreMenu(false);
                        }}
                        className="px-2 py-1 rounded-md bg-slate-100 hover:bg-slate-200 text-xs font-medium text-slate-800"
                      >
                        + Dòng
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          editor.chain().focus().addColumnAfter().run();
                          setShowMoreMenu(false);
                        }}
                        className="px-2 py-1 rounded-md bg-slate-100 hover:bg-slate-200 text-xs font-medium text-slate-800"
                      >
                        + Cột
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          editor.chain().focus().deleteTable().run();
                          setShowMoreMenu(false);
                        }}
                        className="px-2 py-1 rounded-md bg-rose-50 hover:bg-rose-100 text-xs font-medium text-rose-700 inline-flex items-center gap-1"
                      >
                        <Trash2 className="w-3 h-3" /> Xóa bảng
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {imageError && (
        <p className="px-3 py-1.5 text-xs font-medium text-rose-700 bg-rose-50 border-b border-rose-100">
          {imageError}
        </p>
      )}

      {/* Auto-expanding Rich Text Canvas */}
      <div
        className="relative"
        onClick={() => {
          setShowMathMenu(false);
          setShowMoreMenu(false);
        }}
      >
        {isEmpty && (
          <span className="pointer-events-none absolute left-3.5 top-2.5 text-base text-slate-400">
            {placeholder}
          </span>
        )}
        <EditorContent editor={editor} />
      </div>
    </div>
  );
};

/** Read-only sanitized HTML renderer for student & preview views */
export const RichTextContent: React.FC<{
  html?: string;
  fallbackText?: string;
  className?: string;
}> = ({ html, fallbackText = '', className = '' }) => {
  if (html && html.trim().length > 0) {
    const safe = sanitizeRichHtml(html);
    return (
      <div
        className={`edu-richtext ${className}`}
        dangerouslySetInnerHTML={{ __html: safe }}
      />
    );
  }
  return <div className={`whitespace-pre-line ${className}`}>{fallbackText.normalize('NFC')}</div>;
};
