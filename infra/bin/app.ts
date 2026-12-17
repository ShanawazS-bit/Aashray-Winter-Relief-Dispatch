import { App } from 'aws-cdk-lib';
import { DispatchStack } from '../lib/dispatch-stack.js';

const app = new App();
const ctx = (k: string) => app.node.tryGetContext(k);

new DispatchStack(app, 'WinterReliefDispatch', {
  env: { region: ctx('region') ?? 'ap-southeast-2', account: process.env.CDK_DEFAULT_ACCOUNT },
  bedrockModelId: ctx('bedrockModelId'),
  bedrockFoundationModel: ctx('bedrockFoundationModel'),
  webOrigins: ctx('webOrigins') ?? [],
  handoffCodeDigits: Number(ctx('handoffCodeDigits') ?? 6),
  acceptWaitMinutes: Number(ctx('acceptWaitMinutes') ?? 15),
  alertEmail: ctx('alertEmail') || undefined,
  foodMaxMinutes: Number(ctx('foodMaxMinutes') ?? 240),
  foodHotMinC: Number(ctx('foodHotMinC') ?? 60),
  foodColdMaxC: Number(ctx('foodColdMaxC') ?? 5),
  // WhatsApp, one of:
  //   -c whatsappMetaPhoneNumberId=<Meta phone number ID>       direct Cloud API (Meta test number works)
  //   -c whatsappWabaId=waba-... -c whatsappPhoneNumberId=phone-number-id-...   End User Messaging Social
  whatsapp: ctx('whatsappMetaPhoneNumberId')
    ? { mode: 'cloud-api', metaPhoneNumberId: String(ctx('whatsappMetaPhoneNumberId')) }
    : ctx('whatsappWabaId') && ctx('whatsappPhoneNumberId')
      ? { mode: 'social', wabaId: ctx('whatsappWabaId'), phoneNumberId: ctx('whatsappPhoneNumberId') }
      : undefined,
  createGuardrail: ctx('createGuardrail') !== 'false' && ctx('createGuardrail') !== false,
  description: 'Winter Relief Dispatch (hackathon). All shelters, volunteers and supplies are fake seed data.',
});
