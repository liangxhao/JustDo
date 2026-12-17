import { createContext, type PropsWithChildren, useCallback, useContext, useRef, useState } from 'react';

import { Toast, type ToastTone } from './Toast';

type ShowToast = (message: string, tone?: ToastTone) => void;
const ToastContext = createContext<ShowToast>(() => {});

export function ToastProvider({ children }: PropsWithChildren) {
  const sequence = useRef(0);
  const [current, setCurrent] = useState<{ id: number; message: string; tone: ToastTone }>();
  const show = useCallback<ShowToast>((message, tone = 'info') => {
    setCurrent({ id: ++sequence.current, message, tone });
  }, []);
  const close = useCallback(() => {
    setCurrent(latest => latest === current ? undefined : latest);
  }, [current]);

  return <ToastContext.Provider value={show}>
    {children}
    {current && <Toast key={current.id} message={current.message} tone={current.tone} onClose={close} />}
  </ToastContext.Provider>;
}

export function useToast() {
  return useContext(ToastContext);
}
