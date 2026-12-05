/**
 * Injected margin text for the #11 fixtures. Not LLM output. The Explain
 * command (#13) is what will later write real descriptions into the cache.
 */
import { SPIKE_BLOCK_SPECS } from './spikeFixture';

export const MAIN_TF_EXPLANATIONS: Readonly<Record<string, string>> = {
  'variable.environments': 'Lists the environments that share this deploy bucket.',
  'resource.aws_s3_bucket.deploys': 'Creates the S3 bucket that stores deploy artifacts.',
  'resource.aws_s3_bucket_ownership_controls.deploys':
    'Prefers bucket-owner object ownership on the deploys bucket.',
};

export const SG_TF_EXPLANATIONS: Readonly<Record<string, string>> = {
  'module.vpc': 'Creates the VPC this security group belongs to.',
  'resource.aws_security_group.web': 'Defines the web security group and its nested rules.',
  'resource.aws_security_group.web/dynamic.ingress': 'Opens the listed ingress ports to the world.',
  'resource.aws_security_group.web/dynamic.egress': 'Allows all egress traffic from the group.',
};

/** Keys match findBlocks paths on fixtures/spike-nested.ts (TypeScript symbols). */
export const SPIKE_NESTED_EXPLANATIONS: Readonly<Record<string, string>> = Object.fromEntries(
  SPIKE_BLOCK_SPECS.flatMap((spec) => {
    const path =
      spec.id === 'applyDiscount' || spec.id === 'charge' ? `processOrder/${spec.id}` : spec.id;
    return [
      [spec.id, spec.summary],
      [path, spec.summary],
    ];
  }),
);

export function explanationsForFileName(fileName: string): Readonly<Record<string, string>> | undefined {
  const base = fileName.replace(/\\/g, '/').split('/').pop() ?? fileName;
  if (base === 'main.tf') {
    return MAIN_TF_EXPLANATIONS;
  }
  if (base === 'sg.tf') {
    return SG_TF_EXPLANATIONS;
  }
  if (base === 'spike-nested.ts') {
    return SPIKE_NESTED_EXPLANATIONS;
  }
  return undefined;
}
