import { AdminAddUserToGroupCommand, CognitoIdentityProviderClient } from '@aws-sdk/client-cognito-identity-provider';
import type { PostConfirmationTriggerEvent } from 'aws-lambda';
import { mockClient } from 'aws-sdk-client-mock';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { handler } from '../src/handlers/postConfirmation.js';

const cognito = mockClient(CognitoIdentityProviderClient);
const event = (triggerSource: string) =>
  ({
    triggerSource,
    userPoolId: 'ap-southeast-2_TEST',
    userName: 'user-sub-1',
    request: { userAttributes: { email: 'someone@example.com', given_name: 'Asha' } },
    response: {},
  }) as unknown as PostConfirmationTriggerEvent;

beforeEach(() => cognito.reset());

describe('post-confirmation trigger', () => {
  it('a sign-up that asked to list food joins the donor group (still needs approval)', async () => {
    cognito.on(AdminAddUserToGroupCommand).resolves({});
    const e = event('PostConfirmation_ConfirmSignUp');
    (e.request.userAttributes as Record<string, string>)['custom:signupRole'] = 'donor';
    await handler(e);
    expect(cognito.commandCalls(AdminAddUserToGroupCommand)[0]!.args[0].input.GroupName).toBe('donor');
  });

  it('any other signupRole value still means volunteer (never coordinator or caretaker)', async () => {
    cognito.on(AdminAddUserToGroupCommand).resolves({});
    const e = event('PostConfirmation_ConfirmSignUp');
    (e.request.userAttributes as Record<string, string>)['custom:signupRole'] = 'coordinator';
    await handler(e);
    expect(cognito.commandCalls(AdminAddUserToGroupCommand)[0]!.args[0].input.GroupName).toBe('volunteer');
  });

  it('puts a self sign-up into the volunteer group and returns the event to Cognito', async () => {
    cognito.on(AdminAddUserToGroupCommand).resolves({});
    const e = event('PostConfirmation_ConfirmSignUp');
    expect(await handler(e)).toBe(e);
    expect(cognito.commandCalls(AdminAddUserToGroupCommand)[0]!.args[0].input).toEqual({
      UserPoolId: 'ap-southeast-2_TEST',
      Username: 'user-sub-1',
      GroupName: 'volunteer',
    });
  });

  it('never touches a password reset (staff accounts keep their group)', async () => {
    await handler(event('PostConfirmation_ConfirmForgotPassword'));
    expect(cognito.commandCalls(AdminAddUserToGroupCommand)).toHaveLength(0);
  });

  it('fails the confirmation if the group add fails (no half-made volunteer)', async () => {
    cognito.on(AdminAddUserToGroupCommand).rejects(new Error('denied'));
    await expect(handler(event('PostConfirmation_ConfirmSignUp'))).rejects.toThrow('denied');
  });

  it('logs no email or name', async () => {
    cognito.on(AdminAddUserToGroupCommand).resolves({});
    const out = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    await handler(event('PostConfirmation_ConfirmSignUp'));
    const logged = JSON.stringify([out.mock.calls, info.mock.calls, logSpy.mock.calls]);
    expect(logged).not.toContain('someone@example.com');
    expect(logged).not.toContain('Asha');
    out.mockRestore();
    info.mockRestore();
    logSpy.mockRestore();
  });
});
