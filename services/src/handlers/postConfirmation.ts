import { AdminAddUserToGroupCommand, CognitoIdentityProviderClient } from '@aws-sdk/client-cognito-identity-provider';
import { Logger } from '@aws-lambda-powertools/logger';
import type { PostConfirmationTriggerEvent } from 'aws-lambda';

const log = new Logger();
let client: CognitoIdentityProviderClient | undefined;

/**
 * Cognito post-confirmation trigger. Anyone who signs up on their own becomes a volunteer
 * applicant: being in the group shows them nothing until a coordinator approves them (enforced
 * by the API, not here). Staff (coordinator, caretaker) are created by an admin and never
 * pass through self sign-up, so they are untouched. Logs no email or name.
 */
export const handler = async (event: PostConfirmationTriggerEvent) => {
  if (event.triggerSource !== 'PostConfirmation_ConfirmSignUp') return event;
  client ??= new CognitoIdentityProviderClient({});
  await client.send(new AdminAddUserToGroupCommand({ UserPoolId: event.userPoolId, Username: event.userName, GroupName: 'volunteer' }));
  log.info('self sign-up added to volunteer group');
  return event;
};
