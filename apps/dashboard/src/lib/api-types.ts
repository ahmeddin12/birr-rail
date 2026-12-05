// The API's response shapes the Console reads, mirrored from apps/api. Amounts are integer santim.

export interface ApiErrorBody {
  error: {
    type: string;
    code: string;
    message: string;
    request_id: string;
    details: Record<string, unknown> | null;
  };
}

export interface Merchant {
  id: string;
  object: 'merchant';
  name: string;
  created_at: string;
}

export interface ConsoleSession {
  object: 'console_session';
  token: string;
  expires_at: string;
  merchant: Merchant;
}
