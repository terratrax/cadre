import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  POSE_SAVE_CONFIRM_MS,
  PoseLikeThisModal,
  schedulePoseSaveClose,
} from './PoseLikeThisModal';

describe('PoseLikeThisModal', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('surfaces explicit sticky on-device privacy assurance on the initial picker view before selecting a photo', () => {
    const html = renderToStaticMarkup(
      <PoseLikeThisModal
        isOpen
        onSaveAndShoot={vi.fn()}
        onUseOnce={vi.fn()}
        onClose={vi.fn()}
      />
    );

    expect(html).toContain('Analyzed 100% on this phone — photo never uploaded');
    expect(html).toContain('sticky top-0 z-10');
    expect(html).toContain('border-[#10B981]/60 bg-[#10B981]/10');
    expect(html).toContain('Choose a reference portrait');
    expect(html).toContain('Or try a sample portrait');
    expect(html).toContain('data-testid="pose-samples-filter"');
    expect(html).toContain('>All</button>');
    expect(html).toContain('>Women</button>');
    expect(html).toContain('>Men</button>');
    expect(html).toContain("Men&#x27;s Executive");
    expect(html).not.toContain('SHOULDERS');
  });

  it('holds save confirmation visible for 700ms before closing', () => {
    vi.useFakeTimers();
    const onClose = vi.fn();
    const onReset = vi.fn();

    expect(POSE_SAVE_CONFIRM_MS).toBe(700);
    schedulePoseSaveClose(onClose, onReset);

    vi.advanceTimersByTime(699);
    expect(onClose).not.toHaveBeenCalled();
    expect(onReset).not.toHaveBeenCalled();

    vi.advanceTimersByTime(1);
    expect(onReset).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
