import { useEffect, useMemo, useState, type Dispatch, type SetStateAction } from 'react';

function coerceSavedState<T>(saved: T | undefined, initialState: T): T | undefined {
	if (typeof initialState === 'number' && typeof saved === 'string' && saved.trim() !== '') {
		const num = Number(saved);
		if (Number.isFinite(num)) return num as T;
	}
	return saved;
}

export function useSessionState<T>(sessionStorage: any, name: string, initialState: T): [T, Dispatch<SetStateAction<T>>] {
	const savedState = useMemo<T | undefined>(() => {
		try {
			return coerceSavedState(sessionStorage.getProperty(name), initialState);
		} catch (e: unknown) {
			console.warn(`Failed to retrieve session state for ${name}:`, e);
			return undefined;
		}
	}, []);

	const [value, setValue] = useState(savedState ?? initialState);

	useEffect(() => {
		function deepCopy(value: any) {
			if (value === undefined) return undefined;
			return JSON.parse(JSON.stringify(value));
		}
		function onSessionChange() {
			setValue(coerceSavedState(sessionStorage.getProperty(name), initialState) ?? deepCopy(initialState));
		}

		sessionStorage.addEventListener('sessionchange', onSessionChange);
		return () => sessionStorage.removeEventListener('sessionchange', onSessionChange);
	}, []);

	const updateState: Dispatch<SetStateAction<T>> = (newValue) => {
		setValue((prevValue) => {
			const updatedValue = typeof newValue === 'function' ? (newValue as (prev: T) => T)(prevValue) : newValue;
			sessionStorage.setProperty(name, updatedValue);
			return updatedValue;
		});
	};

	return [value, updateState];
}
