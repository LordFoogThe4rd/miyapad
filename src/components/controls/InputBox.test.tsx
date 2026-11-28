// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, fireEvent, cleanup } from '@testing-library/react';
import { html } from 'htm/react';
import { InputBox } from './InputBox';

afterEach(() => {
	cleanup();
});

describe('InputBox', () => {
	it('parses integer strings to numbers when inputMode is numeric', () => {
		const onValueChange = vi.fn();
		const { getByLabelText } = render(
			html`<${InputBox} label="Max Tokens" type="text" inputMode="numeric" value=${10} onValueChange=${onValueChange} />`
		);
		const input = getByLabelText('Max Tokens');

		fireEvent.change(input, { target: { value: '100' } });
		expect(onValueChange).toHaveBeenLastCalledWith(100);

		fireEvent.change(input, { target: { value: '0' } });
		expect(onValueChange).toHaveBeenLastCalledWith(0);

		fireEvent.change(input, { target: { value: '-1' } });
		expect(onValueChange).toHaveBeenLastCalledWith(-1);
	});

	it('allows intermediate empty and minus values and rejects non-numeric input when inputMode is numeric', () => {
		const onValueChange = vi.fn();
		const { getByLabelText } = render(
			html`<${InputBox} label="Seed" type="text" inputMode="numeric" value=${10} onValueChange=${onValueChange} />`
		);
		const input = getByLabelText('Seed');

		fireEvent.change(input, { target: { value: '' } });
		expect(onValueChange).toHaveBeenLastCalledWith('');

		fireEvent.change(input, { target: { value: '-' } });
		expect(onValueChange).toHaveBeenLastCalledWith('-');

		onValueChange.mockClear();
		fireEvent.change(input, { target: { value: '100a' } });
		fireEvent.change(input, { target: { value: '12.5' } });
		expect(onValueChange).not.toHaveBeenCalled();
	});

	it('leaves plain text inputs as strings', () => {
		const onValueChange = vi.fn();
		const { getByLabelText } = render(
			html`<${InputBox} label="Model" type="text" value="" onValueChange=${onValueChange} />`
		);
		fireEvent.change(getByLabelText('Model'), { target: { value: '100' } });
		expect(onValueChange).toHaveBeenLastCalledWith('100');
	});
});
