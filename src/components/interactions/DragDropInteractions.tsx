import React, { useState } from 'react';
import {
  DndContext,
  PointerSensor,
  TouchSensor,
  closestCenter,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
  type DragEndEvent,
} from '@dnd-kit/core';
import {
  SortableContext,
  arrayMove,
  horizontalListSortingStrategy,
  useSortable,
  verticalListSortingStrategy,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { GripVertical, RotateCcw, X } from 'lucide-react';
import type { InteractionConfig, QuestionAnswer } from '../../types/edu';

interface Props {
  config: InteractionConfig;
  answer: QuestionAnswer;
  onChange: (next: QuestionAnswer) => void;
  readOnly?: boolean;
  showCorrectKey?: boolean;
}

function DraggableChip({
  id,
  text,
  selected,
  onSelect,
  disabled,
}: {
  id: string;
  text: string;
  selected?: boolean;
  onSelect?: () => void;
  disabled?: boolean;
}) {
  const { attributes, listeners, setNodeRef, transform, isDragging } = useDraggable({
    id,
    disabled,
  });
  const style = transform
    ? { transform: `translate3d(${transform.x}px, ${transform.y}px, 0)` }
    : undefined;

  return (
    <button
      ref={setNodeRef}
      style={style}
      type="button"
      onClick={onSelect}
      {...listeners}
      {...attributes}
      className={`min-h-[44px] px-4 py-2 rounded-xl border text-base font-medium transition-colors flex items-center gap-2 touch-none ${
        isDragging
          ? 'bg-blue-600 text-white border-blue-700 shadow-lg z-30 opacity-95'
          : selected
          ? 'bg-blue-600 text-white border-blue-700'
          : 'bg-white text-slate-800 border-slate-300 hover:border-blue-500 cursor-grab'
      }`}
    >
      <GripVertical className="w-4 h-4 opacity-60 shrink-0" />
      <span>{text}</span>
    </button>
  );
}

function DroppableZone({
  id,
  label,
  assignedText,
  onClear,
  onTapPlace,
  canTapPlace,
  readOnly,
}: {
  id: string;
  label: string;
  assignedText?: string;
  onClear?: () => void;
  onTapPlace?: () => void;
  canTapPlace?: boolean;
  readOnly?: boolean;
}) {
  const { isOver, setNodeRef } = useDroppable({ id });

  return (
    <div
      ref={setNodeRef}
      onClick={() => {
        if (!readOnly && canTapPlace && onTapPlace) onTapPlace();
      }}
      className={`p-3.5 rounded-xl border-2 border-dashed transition-colors flex flex-wrap items-center justify-between gap-3 ${
        isOver
          ? 'bg-blue-50 border-blue-600'
          : canTapPlace
          ? 'bg-emerald-50/60 border-emerald-400 cursor-pointer'
          : 'bg-slate-50 border-slate-300'
      }`}
    >
      <span className="text-base font-medium text-slate-700">{label}</span>
      {assignedText ? (
        <div className="inline-flex items-center gap-2 bg-blue-600 text-white px-3.5 py-2 rounded-lg text-base font-medium">
          <span>{assignedText}</span>
          {!readOnly && onClear && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onClear();
              }}
              aria-label="Gỡ thẻ"
              className="hover:text-blue-200"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>
      ) : (
        <span className="text-sm text-slate-500">
          {canTapPlace ? 'Nhấn vào đây để đặt thẻ đang chọn' : 'Thả thẻ vào ô này'}
        </span>
      )}
    </div>
  );
}

/** 6. Kéo thả từ hoặc hình (@dnd-kit/core + tap fallback) */
export const DragDropInteraction: React.FC<Props> = ({
  config,
  answer,
  onChange,
  readOnly,
  showCorrectKey,
}) => {
  const tokens = config.dragTokens || [];
  const slots = config.dragSlots || [];
  const assignments = answer.dragAssignments || {};
  const [selectedTokenId, setSelectedTokenId] = useState<string | null>(null);

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 120, tolerance: 6 } })
  );

  const usedTokenIds = new Set(Object.values(assignments));

  const placeToken = (slotId: string, tokenId: string) => {
    const next = { ...assignments };
    for (const [k, v] of Object.entries(next)) {
      if (v === tokenId) delete next[k];
    }
    next[slotId] = tokenId;
    onChange({ ...answer, dragAssignments: next });
    setSelectedTokenId(null);
  };

  const handleDragEnd = (event: DragEndEvent) => {
    if (readOnly) return;
    const { active, over } = event;
    if (over && typeof over.id === 'string' && typeof active.id === 'string') {
      placeToken(over.id, active.id);
    }
  };

  return (
    <DndContext sensors={sensors} onDragEnd={handleDragEnd}>
      <div className="space-y-4">
        {/* Token bank */}
        <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200">
          <p className="text-sm font-medium text-slate-600 mb-2.5">
            Kho thẻ (kéo thẻ vào ô đích hoặc nhấn chọn thẻ rồi nhấn ô đích):
          </p>
          <div className="flex flex-wrap gap-2.5">
            {tokens.map((tok) => {
              const isUsed = usedTokenIds.has(tok.id);
              return (
                <div key={tok.id} className={isUsed ? 'opacity-45' : ''}>
                  <DraggableChip
                    id={tok.id}
                    text={tok.text}
                    selected={selectedTokenId === tok.id}
                    disabled={readOnly}
                    onSelect={() => {
                      if (!readOnly) setSelectedTokenId((prev) => (prev === tok.id ? null : tok.id));
                    }}
                  />
                </div>
              );
            })}
          </div>
        </div>

        {/* Target Slots */}
        <div className="space-y-2.5">
          {slots.map((slot) => {
            const tokId = assignments[slot.id];
            const tok = tokens.find((t) => t.id === tokId);
            return (
              <DroppableZone
                key={slot.id}
                id={slot.id}
                label={slot.label}
                assignedText={tok?.text}
                readOnly={readOnly}
                canTapPlace={Boolean(selectedTokenId)}
                onTapPlace={() => selectedTokenId && placeToken(slot.id, selectedTokenId)}
                onClear={() => {
                  const next = { ...assignments };
                  delete next[slot.id];
                  onChange({ ...answer, dragAssignments: next });
                }}
              />
            );
          })}
        </div>

        {showCorrectKey && (
          <div className="text-sm text-emerald-800 pt-1">
            <span className="font-semibold">Đáp án đúng: </span>
            {slots
              .map((s) => {
                const t = tokens.find((x) => x.id === s.correctTokenId)?.text || '—';
                return `${s.label} → ${t}`;
              })
              .join(' · ')}
          </div>
        )}
      </div>
    </DndContext>
  );
};

function SortableCard({
  id,
  index,
  text,
  imageDataUrl,
  isImageMode,
  disabled,
}: {
  id: string;
  index: number;
  text: string;
  imageDataUrl?: string;
  isImageMode?: boolean;
  disabled?: boolean;
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id,
    disabled,
  });

  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
  };

  return (
    <div
      ref={setNodeRef}
      style={style}
      {...attributes}
      {...listeners}
      className={`min-h-[48px] px-4 py-2.5 rounded-xl border bg-white flex items-center gap-3 select-none touch-none ${
        isDragging
          ? 'border-blue-600 shadow-lg ring-2 ring-blue-200 z-20'
          : 'border-slate-300 hover:border-blue-400 cursor-grab'
      }`}
    >
      <span className="w-7 h-7 rounded-lg bg-blue-50 text-blue-700 font-bold text-sm flex items-center justify-center shrink-0">
        {index + 1}
      </span>
      {isImageMode && imageDataUrl && (
        <img
          src={imageDataUrl}
          alt={text}
          referrerPolicy="no-referrer"
          className="w-14 h-14 rounded-lg object-cover border border-slate-200 shrink-0"
        />
      )}
      <span className="text-base font-medium text-slate-900 flex-1">{text}</span>
      <GripVertical className="w-5 h-5 text-slate-400 shrink-0" />
    </div>
  );
}

/** 8. Sắp xếp từ thành câu & 9. Sắp xếp tranh (@dnd-kit/sortable) */
export const SortableOrderInteraction: React.FC<Props & { isImageMode?: boolean }> = ({
  config,
  answer,
  onChange,
  readOnly,
  isImageMode = false,
  showCorrectKey,
}) => {
  const items = config.orderItems || [];
  const currentIds =
    answer.orderedIds && answer.orderedIds.length === items.length
      ? answer.orderedIds
      : items.map((i) => i.id);

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 100, tolerance: 5 } })
  );

  const handleDragEnd = (event: DragEndEvent) => {
    if (readOnly) return;
    const { active, over } = event;
    if (!over || active.id === over.id) return;
    const oldIndex = currentIds.indexOf(String(active.id));
    const newIndex = currentIds.indexOf(String(over.id));
    if (oldIndex !== -1 && newIndex !== -1) {
      const reordered = arrayMove(currentIds, oldIndex, newIndex);
      onChange({ ...answer, orderedIds: reordered });
    }
  };

  return (
    <div className="space-y-3">
      <p className="text-sm text-slate-600">
        Kéo thả các thẻ theo đúng thứ tự từ 1 đến {items.length}:
      </p>
      <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={handleDragEnd}>
        <SortableContext
          items={currentIds}
          strategy={isImageMode ? verticalListSortingStrategy : horizontalListSortingStrategy}
        >
          <div className={isImageMode ? 'space-y-2.5' : 'flex flex-wrap gap-2.5'}>
            {currentIds.map((id, idx) => {
              const item = items.find((x) => x.id === id);
              if (!item) return null;
              return (
                <SortableCard
                  key={id}
                  id={id}
                  index={idx}
                  text={item.text}
                  imageDataUrl={item.imageDataUrl}
                  isImageMode={isImageMode}
                  disabled={readOnly}
                />
              );
            })}
          </div>
        </SortableContext>
      </DndContext>

      {showCorrectKey && config.correctOrderIds && config.correctOrderIds.length > 0 && (
        <div className="text-sm text-emerald-800 pt-1">
          <span className="font-semibold">Thứ tự đúng: </span>
          {config.correctOrderIds
            .map((id) => items.find((x) => x.id === id)?.text || id)
            .join(' → ')}
        </div>
      )}
    </div>
  );
};

function ClassifyGroupBucket({
  groupId,
  title,
  assignedItems,
  onRemove,
  onTapDrop,
  canTapDrop,
  readOnly,
}: {
  groupId: string;
  title: string;
  assignedItems: { id: string; text: string }[];
  onRemove: (itemId: string) => void;
  onTapDrop: () => void;
  canTapDrop: boolean;
  readOnly?: boolean;
}) {
  const { isOver, setNodeRef } = useDroppable({ id: groupId });

  return (
    <div
      ref={setNodeRef}
      onClick={() => !readOnly && canTapDrop && onTapDrop()}
      className={`p-4 rounded-xl border-2 min-h-[120px] transition-colors ${
        isOver
          ? 'bg-blue-50 border-blue-600'
          : canTapDrop
          ? 'bg-emerald-50/60 border-emerald-400 cursor-pointer'
          : 'bg-white border-slate-200'
      }`}
    >
      <h4 className="font-semibold text-base text-slate-900 mb-3 pb-2 border-b border-slate-100">
        {title}
      </h4>
      <div className="flex flex-wrap gap-2">
        {assignedItems.length === 0 ? (
          <span className="text-sm text-slate-400">
            {canTapDrop ? 'Nhấn để xếp thẻ vào nhóm này' : 'Kéo đối tượng vào đây'}
          </span>
        ) : (
          assignedItems.map((it) => (
            <span
              key={it.id}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-blue-50 border border-blue-200 text-blue-900 text-sm font-medium"
            >
              {it.text}
              {!readOnly && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onRemove(it.id);
                  }}
                  className="text-blue-600 hover:text-rose-600"
                  aria-label="Bỏ khỏi nhóm"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </span>
          ))
        )}
      </div>
    </div>
  );
}

/** 18. Phân loại đối tượng (@dnd-kit/core + tap fallback) */
export const ClassifyInteraction: React.FC<Props> = ({
  config,
  answer,
  onChange,
  readOnly,
  showCorrectKey,
}) => {
  const groups = config.classify?.groups || [];
  const items = config.classify?.items || [];
  const classifyMap = answer.classifyMap || {};
  const [selectedItemId, setSelectedItemId] = useState<string | null>(null);

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 120, tolerance: 6 } })
  );

  const assignToGroup = (itemId: string, groupId: string) => {
    onChange({
      ...answer,
      classifyMap: { ...classifyMap, [itemId]: groupId },
    });
    setSelectedItemId(null);
  };

  const handleDragEnd = (event: DragEndEvent) => {
    if (readOnly) return;
    const { active, over } = event;
    if (over && typeof over.id === 'string' && typeof active.id === 'string') {
      assignToGroup(active.id, over.id);
    }
  };

  const unassigned = items.filter((it) => !classifyMap[it.id]);

  return (
    <DndContext sensors={sensors} onDragEnd={handleDragEnd}>
      <div className="space-y-4">
        <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200">
          <div className="flex items-center justify-between mb-2">
            <span className="text-sm font-medium text-slate-600">
              Đối tượng cần phân loại ({unassigned.length} chưa xếp):
            </span>
            {!readOnly && Object.keys(classifyMap).length > 0 && (
              <button
                type="button"
                onClick={() => onChange({ ...answer, classifyMap: {} })}
                className="inline-flex items-center gap-1 text-sm text-slate-600 hover:text-rose-600"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                Làm lại
              </button>
            )}
          </div>
          <div className="flex flex-wrap gap-2.5">
            {unassigned.length === 0 ? (
              <span className="text-sm text-emerald-700 font-medium">
                Em đã phân loại tất cả đối tượng.
              </span>
            ) : (
              unassigned.map((it) => (
                <DraggableChip
                  key={it.id}
                  id={it.id}
                  text={it.text}
                  selected={selectedItemId === it.id}
                  disabled={readOnly}
                  onSelect={() => {
                    if (!readOnly) setSelectedItemId((prev) => (prev === it.id ? null : it.id));
                  }}
                />
              ))
            )}
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
          {groups.map((grp) => (
            <ClassifyGroupBucket
              key={grp.id}
              groupId={grp.id}
              title={grp.title}
              readOnly={readOnly}
              canTapDrop={Boolean(selectedItemId)}
              onTapDrop={() => selectedItemId && assignToGroup(selectedItemId, grp.id)}
              assignedItems={items.filter((it) => classifyMap[it.id] === grp.id)}
              onRemove={(itemId) => {
                const next = { ...classifyMap };
                delete next[itemId];
                onChange({ ...answer, classifyMap: next });
              }}
            />
          ))}
        </div>

        {showCorrectKey && (
          <div className="text-sm text-emerald-800 pt-1">
            <span className="font-semibold">Đáp án phân loại: </span>
            {groups
              .map((g) => {
                const list = items.filter((i) => i.correctGroupId === g.id).map((i) => i.text);
                return `${g.title}: ${list.join(', ') || '—'}`;
              })
              .join(' · ')}
          </div>
        )}
      </div>
    </DndContext>
  );
};
