import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it } from 'vitest';
import type { PlaylistType } from '../../src/shared/types';
import { MappingForm } from '../../src/web/components/MappingForm';
import { focusNameProblemOnEnter, PlaylistNameField } from '../../src/web/components/PlaylistNameField';
import { mockApi, renderWithProviders } from './helpers';

const plan = { title: 'Night of Prayer', date: '2099-12-13' };

function Harness({ type, initial, planCount }: { type: PlaylistType; initial: string; planCount?: number }) {
  const [name, setName] = useState(initial);
  return (
    <form onKeyDown={focusNameProblemOnEnter} onSubmit={(e) => e.preventDefault()}>
      <PlaylistNameField id="n" label="Playlist name" value={name} onChange={setName} type={type} previewPlan={plan} planCount={planCount} />
      <label htmlFor="other">Other</label>
      <input id="other" />
      <button type="submit" disabled={name.includes('{')}>
        Save
      </button>
    </form>
  );
}

describe('PlaylistNameField', () => {
  it('lists the placeholders as buttons that insert at the cursor, with a preview', async () => {
    render(<Harness type="setlist" initial=" – Event Setlist" />);
    const input = screen.getByLabelText('Playlist name') as HTMLInputElement;
    expect(screen.getByText(/You can use/)).toHaveTextContent(
      'You can use {plan-title} and {plan-date} in the name. They’re filled in from the plan this playlist is following.',
    );
    input.focus();
    input.setSelectionRange(0, 0);
    await userEvent.click(screen.getByRole('button', { name: 'Insert {plan-title}' }));
    expect(input).toHaveValue('{plan-title} – Event Setlist');
    expect(screen.getByText(/^Now:/)).toHaveTextContent('Now: Night of Prayer – Event Setlist');
    expect(input).toHaveAttribute('aria-invalid', 'false');
  });

  it('on a Plans playlist, gives the one-plan or several-plans help', () => {
    const { unmount } = render(<Harness type="plan" initial="Retreat" planCount={1} />);
    expect(screen.getByText(/You can use/)).toHaveTextContent('You can use {plan-title} and {plan-date} in the name.');
    expect(screen.getByRole('button', { name: 'Insert {plan-title}' })).toBeInTheDocument();
    unmount();
    render(<Harness type="plan" initial="Retreat" planCount={2} />);
    expect(screen.getByText(/You can use/)).toHaveTextContent(
      'You can use {plan-date} in the name. It becomes the dates of the plans, such as Feb 5 – 7.',
    );
    expect(screen.queryByRole('button', { name: 'Insert {plan-title}' })).not.toBeInTheDocument();
  });

  it('on a Plans playlist with several plans, refuses {plan-title} with the verbatim message', () => {
    render(<Harness type="plan" initial="{plan-title}" planCount={2} />);
    expect(screen.getByRole('alert')).toHaveTextContent(
      '⚠ This playlist has more than one plan, so {plan-title} can’t be used. Type the event’s name instead, for example “Winter Retreat – {plan-date}”.',
    );
  });

  it('on a songbook, shows a red inline message at once, with a one-click fix', async () => {
    render(<Harness type="songbook" initial="{plan-title} – Songbook" />);
    const input = screen.getByLabelText('Playlist name');
    const alert = screen.getByRole('alert');
    expect(alert).toHaveClass('error');
    expect(alert).toHaveTextContent(
      '⚠ Songbook playlists cover many plans, so {plan-title} can’t be used here. Remove it, or choose Setlist or Plans.',
    );
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(input.getAttribute('aria-describedby')).toContain('n-problem');
    expect(screen.queryByText(/You can use/)).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Remove placeholders' }));
    expect(input).toHaveValue('Songbook');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('names a misspelled placeholder', () => {
    render(<Harness type="setlist" initial="{plan-name} – Setlist" />);
    expect(screen.getByRole('alert')).toHaveTextContent('{plan-name} isn’t a placeholder. Use {plan-title} or {plan-date}.');
  });

  it('Enter elsewhere in the form moves the cursor to the name while it has a problem', () => {
    render(<Harness type="songbook" initial="{plan-date} songs" />);
    const other = screen.getByLabelText('Other');
    other.focus();
    fireEvent.keyDown(other, { key: 'Enter' });
    expect(screen.getByLabelText('Playlist name')).toHaveFocus();
  });
});

describe('MappingForm with a placeholder name', () => {
  it('switching to Songbook after typing a placeholder flags the name and disables Save', async () => {
    mockApi({
      'GET /api/spotify/playlists': [],
      'GET /api/mappings': [],
      'GET /api/pco/service-types': [{ id: 'st1', name: 'Events' }],
      'GET /api/pco/service-types/st1/plans': [
        { id: 'pl1', serviceTypeId: 'st1', title: 'Night of Prayer', firstTimeStart: '2099-12-13T23:00:00.000Z', lastTimeEnd: '2099-12-14T00:30:00.000Z', songCount: 3 },
      ],
    });
    renderWithProviders(<MappingForm />);
    await screen.findByRole('option', { name: 'Events' });
    await userEvent.selectOptions(screen.getByLabelText('Service type in Planning Center'), 'st1');
    await userEvent.click(screen.getByRole('radio', { name: /Create a new playlist/ }));
    const name = screen.getByLabelText('Playlist name');
    await userEvent.clear(name);
    await userEvent.click(name);
    await userEvent.paste('{plan-title} – Event Setlist');
    await waitFor(() => expect(screen.getByText(/^Now:/)).toHaveTextContent('Now: Night of Prayer – Event Setlist'));
    expect(screen.getByRole('button', { name: 'Save playlist' })).toBeEnabled();

    await userEvent.click(screen.getByRole('radio', { name: /Songbook/ }));
    expect(screen.getByRole('alert')).toHaveTextContent(/Songbook playlists cover many plans/);
    expect(screen.getByRole('button', { name: 'Save playlist' })).toBeDisabled();
  });
});
