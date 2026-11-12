import { createContext, useContext } from 'react';
import type { AppApi } from './types';

export const AppCtx = createContext<AppApi>(null as unknown as AppApi);
/** Access the app API (namespace, navigation, flash, dialogs...). */
export const useApp = () => useContext(AppCtx);
