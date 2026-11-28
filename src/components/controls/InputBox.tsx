import { html } from 'htm/react';

interface InputBoxProps {
	label: string;
	className?: string;
	tooltip?: string;
	tooltipSize?: string;
	value: string | number;
	type?: string;
	datalist?: string[];
	onValueChange: (value: string | number) => void;
	children?: React.ReactNode;
}

export function InputBox({
	label,
	className,
	tooltip,
	tooltipSize,
	value,
	type,
	datalist,
	onValueChange,
	children,
	...props
}: InputBoxProps & Omit<React.InputHTMLAttributes<HTMLInputElement>, 'value' | 'type' | 'onChange' | 'children'>) {
	return html`
		<label className="InputBox ${tooltip ? 'tooltip' : ''}">
			${label}
			<div className="${children ? 'hbox-flex' : ''}">
				<input
					className="flex1 ${className}"
					type=${type || 'text'}
					list="${datalist ? label + '-datalist' : ''}"
					value=${value}
					size="1"
					onChange=${(e: React.ChangeEvent<HTMLInputElement>) => {
						const target = e.target;
						const isNumeric = type !== 'number' && props.inputMode === 'numeric';
						const pattern = props.pattern ?? (isNumeric ? '^-?[0-9]*$' : undefined);
						if (pattern && !new RegExp(pattern).test(target.value))
							return;
						let nextValue: string | number = type === 'number' ? target.valueAsNumber : target.value;
						if (isNumeric && target.value && !isNaN(+target.value))
							nextValue = +target.value;
						onValueChange(nextValue);
					}}
					...${props}/>
				${children}
			</div>
			${datalist && html`
				<datalist id="${label + '-datalist'}">
					${datalist.map((opt: string) => html`
						<option key="${opt}">
							${opt}
						</option>`)}
				</datalist>`}
			${tooltip && html`
				<span className="tooltiptext ${tooltipSize || ''}">
					${tooltip}
				</span>`}
		</label>`;
}
