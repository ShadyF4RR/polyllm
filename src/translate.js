'use strict';

/** Extract plain text from an OpenAI message content field. */
function contentToText(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (part.type === 'text' && typeof part.text === 'string') return part.text;
        if (part.type === 'image_url') return '[image attached — not supported by this bridge]';
        return '';
      })
      .filter(Boolean)
      .join('\n');
  }
  return '';
}

/**
 * Flatten an OpenAI messages array into a single prompt string.
 * System messages become a preamble; earlier turns become a transcript;
 * the final user message is the direct instruction.
 */
function messagesToPrompt(messages) {
  const systemParts = [];
  const transcript = [];
  let lastUserText = '';

  for (const msg of messages) {
    const text = contentToText(msg.content);
    if (!text) continue;

    if (msg.role === 'system') {
      systemParts.push(text);
    } else if (msg.role === 'user') {
      if (lastUserText) transcript.push(`User: ${lastUserText}`);
      lastUserText = text;
    } else if (msg.role === 'assistant') {
      transcript.push(`Assistant: ${text}`);
    }
  }

  const sections = [];
  if (systemParts.length) sections.push(systemParts.join('\n\n'));
  if (transcript.length) sections.push('Previous conversation:\n' + transcript.join('\n'));
  sections.push(lastUserText || transcript.pop() || '');

  return sections.filter(Boolean).join('\n\n');
}

/** Extract only the newest user message (for session resume). */
function lastUserMessage(messages) {
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role === 'user') return contentToText(messages[i].content);
  }
  return '';
}

/** Extract the system prompt (for providers that support it natively). */
function extractSystemPrompt(messages) {
  return messages
    .filter((m) => m.role === 'system')
    .map((m) => contentToText(m.content))
    .filter(Boolean)
    .join('\n\n');
}

module.exports = { contentToText, messagesToPrompt, lastUserMessage, extractSystemPrompt };
