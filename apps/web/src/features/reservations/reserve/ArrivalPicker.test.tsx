import { defaultArrival, toArrivalIso } from '@mypark/contracts';
import { fireEvent, screen, within } from '@testing-library/react';
import { useState } from 'react';
import { describe, expect, test } from 'vitest';
import { renderWithProviders } from '@/testing/render';
import { jsonResponse } from '@/testing/fetch';
import { ArrivalPicker } from './ArrivalPicker';
import { QuoteSummary } from './QuoteSummary';
import { useQuote } from './useQuote';
import { advance, api, hourSelect, LOT_ID, minuteSelect, NOW, R, settle, installFakeClock } from './test-utils';
import { quoteFixture, successBody } from '@mypark/contracts/fixtures';

installFakeClock();

/** The picker and the quote hook wired the way the form wires them, without the rest of step 1. */
function Harness() {
  const [picked, setPicked] = useState(() => defaultArrival(NOW));
  const { quote, pending } = useQuote({ lotId: LOT_ID, arrivalIso: toArrivalIso(picked), vehicleId: 'v1' });
  return (
    <>
      <ArrivalPicker now={NOW} value={picked} onChange={setPicked} />
      <QuoteSummary quote={quote} pending={pending} adjusted={false} />
    </>
  );
}

async function ready() {
  renderWithProviders(<Harness />);
  await settle();
}

describe('ArrivalPicker and useQuote', () => {
  test('quotes 400 ms after a change and aborts the older request', async () => {
    let first: AbortSignal | null | undefined;
    const { quotes } = api({
      quote: (_body, signal, call) => {
        if (call === 1) first = signal;
        // The second request never answers, so a third change has something to abort.
        return call === 1 ? new Promise<Response>(() => {}) : jsonResponse(200, successBody(quoteFixture));
      },
    });
    await ready();
    expect(quotes()).toHaveLength(1);

    fireEvent.change(minuteSelect(), { target: { value: '45' } });
    await advance(100);
    fireEvent.change(minuteSelect(), { target: { value: '50' } });
    await advance(399);
    expect(quotes()).toHaveLength(1);
    await advance(1);
    expect(quotes()).toHaveLength(2);

    fireEvent.change(minuteSelect(), { target: { value: '55' } });
    await advance(400);
    expect(quotes()).toHaveLength(3);
    expect(first?.aborted).toBe(true);
  });


  test('the picker shows Santo Domingo hours on a UTC machine', async () => {
    const original = process.env.TZ;
    process.env.TZ = 'UTC';
    try {
      api();
      await ready();
      const first = within(hourSelect()).getAllByRole('option')[0]!;
      // 13:02Z is 9:02 a. m. in Santo Domingo, so the earliest hour is 9 and the default is 9:35.
      expect((first as HTMLOptionElement).value).toBe('9');
      expect(hourSelect().value).toBe('9');
      expect(minuteSelect().value).toBe('35');
    } finally {
      if (original === undefined) delete process.env.TZ;
      else process.env.TZ = original;
    }
  });

  test('date chips are a radio group and wrap; selects are labelled', async () => {
    api();
    await ready();

    const group = screen.getByRole('radiogroup', { name: R.date.label });
    expect(within(group).getByRole('radio', { name: /^Hoy/ })).toBeChecked();
    expect(within(group).getByRole('radio', { name: /^Mañana/ })).not.toBeChecked();
    expect(within(group).getAllByRole('radio')).toHaveLength(8);
    // Two lines per chip, in lot time: Today / Mon 30, then weekday / day and month.
    const lines = (radio: HTMLElement) => {
      const chip = radio.nextElementSibling!;
      return [chip.firstChild!.textContent, chip.querySelector('small')!.textContent];
    };
    expect(within(group).getAllByRole('radio').slice(0, 3).map(lines)).toEqual([
      ['Hoy', 'lun 30'],
      ['Mañana', 'mar 1'],
      ['mié', '2 dic'],
    ]);
    expect(screen.getByText(R.time.hint)).toBeInTheDocument();
    expect(group.className).toContain('flex-wrap');
    expect(group.className).not.toContain('overflow-x');
    expect(hourSelect()).toBeInTheDocument();
    expect(minuteSelect()).toBeInTheDocument();
  });
});
