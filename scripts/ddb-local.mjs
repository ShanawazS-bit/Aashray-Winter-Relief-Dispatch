// Runs DynamoDB Local (AWS's official local engine) in memory on port 8000, for the
// DynamoDB integration tests. Needs Java 17+ and the archive extracted into .dynamodb-local/:
//   mkdir -p .dynamodb-local && curl -fsSL https://d1ni2b6xgvw0s0.cloudfront.net/v2.x/dynamodb_local_latest.tar.gz | tar -xz -C .dynamodb-local
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

const dir = join(process.cwd(), '.dynamodb-local');
if (!existsSync(join(dir, 'DynamoDBLocal.jar'))) {
  console.error('DynamoDB Local is not installed in .dynamodb-local/. See the download command at the top of scripts/ddb-local.mjs.');
  process.exit(1);
}
const port = process.env.DYNAMODB_LOCAL_PORT ?? '8000';
const child = spawn('java', ['-Djava.library.path=./DynamoDBLocal_lib', '-jar', 'DynamoDBLocal.jar', '-inMemory', '-port', port], { cwd: dir, stdio: 'inherit' });
child.on('exit', (code) => process.exit(code ?? 0));
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => child.kill(sig));
