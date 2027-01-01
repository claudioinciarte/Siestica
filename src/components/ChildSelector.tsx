'use client';

import { useEffect, useId, useRef, useState } from 'react';
import Link from 'next/link';
import { ChildProfile } from '@/domain/types';

interface ChildSelectorProps {
  childrenList: ChildProfile[];
  activeChild: ChildProfile;
  onSelect: (childId: string) => void;
  showManageLink?: boolean;
}

export function ChildSelector({
  childrenList,
  activeChild,
  onSelect,
  showManageLink = false,
}: ChildSelectorProps) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const listId = useId();

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpen(false);
      }
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  return (
    <div className="child-menu-wrap" ref={rootRef}>
      <button
        type="button"
        className="child-select-trigger"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={listId}
        aria-label={`Bebé activo: ${activeChild.alias}. Cambiar bebé`}
        onClick={() => setOpen((prev) => !prev)}
      >
        <span className="child-select-label">{activeChild.alias}</span>
        <svg
          className="child-select-chevron"
          data-open={open ? 'true' : 'false'}
          width="16"
          height="16"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.4"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M6 9l6 6 6-6" />
        </svg>
      </button>

      {open && (
        <div id={listId} className="child-menu-popover" role="listbox" aria-label="Seleccionar bebé">
          {childrenList.map((child) => {
            const isSelected = child.id === activeChild.id;
            return (
              <button
                key={child.id}
                type="button"
                role="option"
                aria-selected={isSelected}
                className="child-menu-option"
                data-selected={isSelected ? 'true' : 'false'}
                onClick={() => {
                  onSelect(child.id);
                  setOpen(false);
                }}
              >
                <span>{child.alias}</span>
                {isSelected && (
                  <svg
                    width="16"
                    height="16"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2.6"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    <path d="M5 12.5l4.5 4.5L19 7.5" />
                  </svg>
                )}
              </button>
            );
          })}
          {showManageLink && (
            <>
              <div className="child-menu-divider" aria-hidden="true" />
              <Link
                href="/hogar"
                className="child-menu-link"
                onClick={() => setOpen(false)}
              >
                + Gestionar bebés
              </Link>
            </>
          )}
        </div>
      )}
    </div>
  );
}
