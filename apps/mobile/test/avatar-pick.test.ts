import { describe, expect, it } from 'vite-plus/test';
import {
  avatarBusy,
  avatarChange,
  changeAvatar,
  onAvatarChange,
  settleAvatar,
} from '../src/avatar-pick.ts';

const image = { uri: 'file:///a.jpg', mimeType: 'image/jpeg', fileName: 'a.jpg', fileSize: 10 };

describe('avatar changes', () => {
  it('keep each change for its account, apart from any row, and tell who listens', () => {
    let told = 0;
    const stop = onAvatarChange(() => (told += 1));
    changeAvatar('me', { chosen: image });
    expect(avatarChange('me').chosen).toEqual(image);
    expect(avatarChange('other')).toEqual({ chosen: null, status: { kind: 'idle' } });
    changeAvatar('me', { status: { kind: 'uploading' } });
    expect(avatarBusy('me')).toBe(true);
    // Unchanged reads are the same object, for the screen that subscribes.
    expect(avatarChange('me')).toBe(avatarChange('me'));
    changeAvatar('me', { chosen: null, status: { kind: 'done', say: () => 'saved' } });
    expect(avatarChange('me').chosen).toBeNull();
    expect(avatarBusy('me')).toBe(false);
    // Another account's change lets this one's go.
    changeAvatar('other', { chosen: image });
    expect(avatarChange('me').chosen).toBeNull();
    stop();
    expect(told).toBe(4);
  });

  it('take what an upload came to only while the change is still its account’s', () => {
    changeAvatar('first', { status: { kind: 'uploading' } });
    // Signed out, and another account chose a picture.
    changeAvatar('second', { chosen: image });
    settleAvatar('first', { chosen: null, status: { kind: 'done', say: () => 'saved' } });
    expect(avatarChange('second').chosen).toEqual(image);
    expect(avatarChange('second').status.kind).toBe('idle');
  });
});
