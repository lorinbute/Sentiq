// Before each test: nothing shared from the one before (FIX-BOT5S: the eToro reads kept a few seconds).
import { beforeEach } from 'vitest';
import { resetEtoroShared } from '../exchange/etoro-shared.ts';

beforeEach(() => {
  resetEtoroShared();
});
