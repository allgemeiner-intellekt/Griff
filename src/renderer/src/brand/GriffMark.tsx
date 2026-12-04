/**
 * The Griff mark for in-app chrome. Both files are generated from
 * brand/griff-mark.mjs (npm run generate:brand); import them only through here.
 */
import React from 'react';
import markLarge from '../../../../brand/generated/griff-mark.svg';
import markSmall from '../../../../brand/generated/griff-mark-small.svg';

type GriffMarkProps = {
  /** `small`: bold silhouette master for icon-sized UI (up to ~48 px). `large`: full mark with the shadow line. */
  variant?: 'small' | 'large';
  className?: string;
  alt?: string;
};

export function GriffMark({ variant = 'small', className, alt = '' }: GriffMarkProps): JSX.Element {
  return <img src={variant === 'large' ? markLarge : markSmall} alt={alt} className={className} draggable={false} />;
}
