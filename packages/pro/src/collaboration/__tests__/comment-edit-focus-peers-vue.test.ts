/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { vueFocus } from '../../__tests__/review-comment-focus-vue-mount.ts';
import { describeCommentFocusPeers } from './comment-edit-focus-peers-cases.ts';

describeCommentFocusPeers('Vue', vueFocus);
