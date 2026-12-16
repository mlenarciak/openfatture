import { createContext, useContext } from 'react';
import type { Company, Document as Invoice } from '@openfatture/domain';

export interface Workspace {
  company: Company;
  newInvoice: () => void;
  openDocument: (invoice: Invoice) => void;
  notify: (message: string, error?: boolean) => void;
}
export const WorkspaceContext = createContext<Workspace | null>(null);
/** The selected company and the shell's actions; only used under `AppShell`. */
export const useWorkspace = () => useContext(WorkspaceContext)!;
