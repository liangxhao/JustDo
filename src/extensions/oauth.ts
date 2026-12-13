export interface OAuthAccess {
  token: string;
  version: string;
}

export interface OAuthRequest {
  mcpTokenRequest: string;
  id: string;
  binding: string;
  rejected?: string;
}

export interface OAuthReply {
  mcpTokenReply: string;
  access?: OAuthAccess;
}
