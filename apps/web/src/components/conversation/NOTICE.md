# LoopForge attribution

The conversation workspace in this directory ports interface structure,
interaction behaviour, layout and copy from the LoopForge chatbot workbench:

- Source: https://github.com/Tencent/LoopForge (`chatbot/src`)
- License: MIT, Copyright (C) 2026 Tencent. All rights reserved.
- Adapted here for this studio's dark glass theme and its existing
  `/api/projects/:id/conversation` protocol. No LoopForge server code or
  data layer is included.

Ported files and their main upstream counterparts:

| Local | LoopForge |
| --- | --- |
| `MessageHistory.tsx` | `chatbot/src/MessageHistory.jsx` |
| `TurnNavigator.tsx` | `chatbot/src/TurnNavigator.jsx`, `turn-navigator.js/.css` |
| `ReplyTrace.tsx` | `chatbot/src/ActivityTrace.jsx` |
| `InteractionCard.tsx` | `chatbot/src/NativeApprovalPanel.jsx` |
| `Composer.tsx` | `chatbot/src/App.jsx` composer region |
| `MessageHistory.tsx` (queue tray) | `chatbot/src/QueuedMessages.jsx` |
| `conversation.css` | `chatbot/src/styles.css`, `message-queue.css`, `native-approval.css` |
| `helpers.ts` | `chatbot/src/api.js`, `message-info.js` |

MIT License text:

Copyright (C) 2026 Tencent. All rights reserved.

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
