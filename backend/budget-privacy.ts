import { maskProtocolQuestion as maskProtocol, containsUnmaskedPersonalData as protocolPersonal } from './protocol-privacy.ts';
import { maskProtocolQuestion as maskConversation, containsUnmaskedPersonalData as conversationPersonal, createConversationPrivacy, type PrivacyPerson, type ProtocolPrivacyContext } from './telegram-conversation-privacy.ts';

// Preserve Protocols' address handling and the existing C-3 directory pseudonyms.
export { createConversationPrivacy, type PrivacyPerson };
export function maskProtocolQuestion(text: string, context: ProtocolPrivacyContext = {}): string {
  return maskProtocol(maskConversation(text, context), context);
}
export function containsUnmaskedPersonalData(text: string): boolean {
  return protocolPersonal(text) || conversationPersonal(text);
}
