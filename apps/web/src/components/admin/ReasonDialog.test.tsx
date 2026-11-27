import { ApiError } from '@mypark/contracts';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { describe, expect, test, vi } from 'vitest';
import { renderWithProviders } from '@/testing/render';
import { ReasonDialog } from './ReasonDialog';

function setup(extra: Partial<React.ComponentProps<typeof ReasonDialog>> = {}) {
  const onConfirm = vi.fn();
  const onClose = vi.fn();
  renderWithProviders(
    <ReasonDialog
      title="Cancelar reserva"
      consequence="Se reembolsarán RD$150"
      confirmLabel="Cancelar reserva"
      onConfirm={onConfirm}
      onClose={onClose}
      {...extra}
    />,
  );
  return { onConfirm, onClose };
}

describe('ReasonDialog', () => {
  test('shows the consequence and the hint, and focuses the textarea', () => {
    setup();
    expect(screen.getByRole('dialog', { name: 'Cancelar reserva' })).toBeInTheDocument();
    expect(screen.getByText('Se reembolsarán RD$150')).toBeInTheDocument();
    expect(screen.getByText('No incluyas datos personales')).toBeInTheDocument();
    expect(screen.getByLabelText('Motivo')).toHaveFocus();
  });

  test('blocks submit under 3 characters, then sends the trimmed reason', async () => {
    const { onConfirm } = setup();
    const confirm = screen.getByRole('button', { name: 'Cancelar reserva' });

    fireEvent.change(screen.getByLabelText('Motivo'), { target: { value: ' a ' } });
    fireEvent.click(confirm);
    expect(onConfirm).not.toHaveBeenCalled();
    expect(await screen.findByText(/al menos 3 caracteres/i)).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Motivo'), { target: { value: '  Barrera averiada  ' } });
    fireEvent.click(confirm);
    await waitFor(() => expect(onConfirm).toHaveBeenCalledWith('Barrera averiada'));
  });

  test('Escape closes', () => {
    const { onClose } = setup();
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  test('maps a 422 admin.reason_required to the field', () => {
    setup({ error: new ApiError({ code: 'admin.reason_required', message: 'x', status: 422 }) });
    expect(screen.getByLabelText('Motivo')).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByText('Escribe un motivo de 3 a 500 caracteres.')).toBeInTheDocument();
  });

  test('another error shows in a banner, and children render above the reason', () => {
    setup({
      error: new ApiError({ code: 'rate_limit.exceeded', message: 'x', status: 429 }),
      children: <p>Reembolso</p>,
    });
    expect(screen.getByRole('alert')).toBeInTheDocument();
    const child = screen.getByText('Reembolso');
    const field = screen.getByLabelText('Motivo');
    expect(child.compareDocumentPosition(field) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  test('the native cancel event closes through onClose', () => {
    const { onClose } = setup();
    const event = new Event('cancel', { cancelable: true, bubbles: false });
    fireEvent(screen.getByRole('dialog'), event);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(event.defaultPrevented).toBe(true);
  });

  test('focus returns to the opener when the dialog closes', () => {
    function Host() {
      const [open, setOpen] = useState(false);
      return (
        <>
          <button onClick={() => setOpen(true)}>Abrir</button>
          {open ? <ReasonDialog title="T" consequence="C" confirmLabel="Ok" onConfirm={vi.fn()} onClose={() => setOpen(false)} /> : null}
        </>
      );
    }
    renderWithProviders(<Host />);
    const opener = screen.getByRole('button', { name: 'Abrir' });
    opener.focus();
    fireEvent.click(opener);
    expect(screen.getByLabelText('Motivo')).toHaveFocus();

    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });

    expect(screen.queryByRole('dialog')).toBeNull();
    expect(opener).toHaveFocus();
  });
});

describe('ReasonDialog label and wait', () => {
  test('label replaces Motivo and keeps the no-personal-data hint', () => {
    setup({ label: 'Nota' });
    expect(screen.getByLabelText('Nota')).toHaveFocus();
    expect(screen.queryByLabelText('Motivo')).not.toBeInTheDocument();
    expect(screen.getByText('No incluyas datos personales')).toBeInTheDocument();
  });

  test('a 429 with only the Retry-After header shows the wait', () => {
    setup({
      error: new ApiError({ code: 'rate_limit.exceeded', message: 'x', status: 429, details: { retry_after_header: '45' } }),
    });
    expect(screen.getByRole('alert')).toHaveTextContent('45 s');
  });
});
