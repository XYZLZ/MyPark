import { fireEvent, screen } from '@testing-library/react';
import { useState } from 'react';
import { describe, expect, test, vi } from 'vitest';
import { renderWithProviders } from '@/testing/render';
import { OnceSecretDialog } from './OnceSecretDialog';

function Host() {
  const [secret, setSecret] = useState<string | null>('TK-ABC-123');
  return secret === null ? <p>cerrado</p> : <OnceSecretDialog title="Nuevo ticket" secret={secret} onClose={() => setSecret(null)} />;
}

describe('OnceSecretDialog', () => {
  test('shows the secret once; after close it is not in the DOM', async () => {
    const { container } = renderWithProviders(<Host />);

    expect(screen.getByText('TK-ABC-123')).toBeInTheDocument();
    expect(screen.getByText('No volverá a mostrarse')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Cerrar' }));

    expect(screen.getByText('cerrado')).toBeInTheDocument();
    expect(container.ownerDocument.body.textContent).not.toContain('TK-ABC-123');
  });

  test('the copy button writes the secret to the clipboard', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    renderWithProviders(<Host />);

    fireEvent.click(screen.getByRole('button', { name: 'Copiar' }));

    expect(writeText).toHaveBeenCalledWith('TK-ABC-123');
    expect(await screen.findByRole('button', { name: 'Copiado' })).toBeInTheDocument();
  });
});
