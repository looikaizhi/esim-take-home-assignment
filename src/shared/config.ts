import { z } from 'zod';

const variables = z.object({
  DATABASE_URL: z.string().regex(/^postgres(ql)?:\/\//, 'must start with postgresql://'),
  PORT: z.string().regex(/^\d+$/, 'must be a whole number').transform(Number).pipe(z.number().max(65535)),
});

/** Also the injection token, which is why it is a class. */
export abstract class Config {
  abstract readonly databaseUrl: string;
  abstract readonly port: number;
}

/** Throws one error naming every variable that is missing or invalid, never its value. */
export function loadConfig(env: NodeJS.ProcessEnv): Config {
  const result = variables.safeParse(env);
  if (!result.success) {
    const problems = result.error.issues.map((issue) => {
      const name = String(issue.path[0]);
      return env[name] ? `${name} is invalid: ${issue.message}` : `${name} is missing`;
    });
    throw new Error(`Check the environment, see .env.example:\n  ${problems.join('\n  ')}`);
  }
  const { DATABASE_URL, PORT } = result.data;
  return { databaseUrl: DATABASE_URL, port: PORT };
}
