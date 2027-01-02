/*
 * Copyright (C) 2025 Isekai
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU Affero General Public License for more details.
 *
 * You should have received a copy of the GNU Affero General Public License
 * along with this program.  If not, see <https://www.gnu.org/licenses/>.
 */

import { useRef, type PointerEvent, type ReactNode } from 'react';
import { Check, X } from 'lucide-react';
import { cn } from '@/lib/utils';

/** The finger has chosen a direction after this many pixels. */
const START = 8;
/** Phones go back when a finger comes in from the edge. */
const EDGE = 20;
const FAR = 0.28;
/** Pixels in a millisecond, for a short quick swipe */
const FAST = 0.5;
const FLY_MS = 160;

interface SwipeCardProps {
  /** To the right */
  onApprove(): unknown;
  /** To the left */
  onReject(): unknown;
  /** What is underneath, seen while the card moves */
  behind?: ReactNode;
  children: ReactNode;
}

interface Swipe {
  pointer: number;
  x: number;
  y: number;
  at: number;
  isMoving: boolean;
}

/** An image that a finger moves to the right to approve it and to the left to reject it. */
export function SwipeCard({ onApprove, onReject, behind, children }: SwipeCardProps) {
  const card = useRef<HTMLDivElement>(null);
  const under = useRef<HTMLDivElement>(null);
  const swipe = useRef<Swipe | null>(null);
  const isFlying = useRef(false);

  /** Without React, so that it stays under the finger. */
  const show = (x: number, ms = 0) => {
    if (!card.current) return;
    const { style, offsetWidth } = card.current;
    const part = offsetWidth ? Math.min(1, Math.abs(x) / (offsetWidth * FAR)) : 0;
    style.transition = ms ? `transform ${ms}ms ease-out` : 'none';
    style.transform = x ? `translateX(${x}px) rotate(${x / 40}deg)` : '';
    style.setProperty('--approve', String(x > 0 ? part : 0));
    style.setProperty('--reject', String(x < 0 ? part : 0));
    if (under.current) under.current.style.opacity = String(part);
  };
  const cancel = () => {
    if (!swipe.current) return;
    swipe.current = null;
    show(0, FLY_MS);
  };

  const onPointerDown = (event: PointerEvent) => {
    if (isFlying.current || event.pointerType === 'mouse') return;
    // Two fingers zoom, and a zoomed page is moved with one
    if (!event.isPrimary || (window.visualViewport?.scale ?? 1) > 1.01) return cancel();
    const { clientX: x, clientY: y } = event;
    if (x < EDGE || x > window.innerWidth - EDGE) return;
    if ((event.target as Element).closest('button, a')) return;
    swipe.current = { pointer: event.pointerId, x, y, at: event.timeStamp, isMoving: false };
  };
  const onPointerMove = (event: PointerEvent) => {
    const now = swipe.current;
    if (!now || event.pointerId !== now.pointer) return;
    const [x, y] = [event.clientX - now.x, event.clientY - now.y];
    if (!now.isMoving) {
      if (Math.max(Math.abs(x), Math.abs(y)) < START) return;
      if (Math.abs(y) > Math.abs(x)) return cancel();
      now.isMoving = true;
      card.current?.setPointerCapture?.(event.pointerId);
    }
    show(x);
  };
  const onPointerUp = (event: PointerEvent) => {
    const now = swipe.current;
    if (!now || event.pointerId !== now.pointer) return;
    const x = event.clientX - now.x;
    const width = card.current?.offsetWidth || window.innerWidth;
    const speed = Math.abs(x) / Math.max(1, event.timeStamp - now.at);
    const isMeant = Math.abs(x) > width * FAR || (Math.abs(x) > 48 && speed > FAST);
    if (!now.isMoving || !isMeant) return cancel();
    swipe.current = null;
    isFlying.current = true;
    show(Math.sign(x) * (width + 80), FLY_MS);
    setTimeout(() => {
      void Promise.resolve(x > 0 ? onApprove() : onReject());
      isFlying.current = false;
      // The next image has its own card. If this one stays, it comes back.
      show(0, FLY_MS);
    }, FLY_MS);
  };

  return (
    <div className="relative h-full min-h-0 [touch-action:pan-y_pinch-zoom]">
      <div ref={under} aria-hidden="true" className="absolute inset-0 opacity-0">
        {behind}
      </div>
      <div
        ref={card}
        data-testid="swipe-card"
        className="relative h-full min-h-0"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={cancel}
      >
        {children}
        <Stamp className="left-4 -rotate-12 bg-primary text-primary-foreground opacity-[var(--approve,0)]">
          <Check strokeWidth={3} className="h-6 w-6" /> Approve
        </Stamp>
        <Stamp className="right-4 rotate-12 bg-destructive text-destructive-foreground opacity-[var(--reject,0)]">
          <X strokeWidth={3} className="h-6 w-6" /> Reject
        </Stamp>
      </div>
    </div>
  );
}

function Stamp({ className, children }: { className: string; children: ReactNode }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        'pointer-events-none absolute top-8 flex items-center gap-2 rounded-lg px-4 py-2 text-lg font-semibold',
        className
      )}
    >
      {children}
    </span>
  );
}
