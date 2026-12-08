import { PROCESS_DETAILS_ICON_PATHS } from '@shared/cowork/processDetailsIcon';
import React from 'react';

const BrainIcon: React.FC<{ className?: string }> = ({ className }) => {
  return (
    <svg
      className={className}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {PROCESS_DETAILS_ICON_PATHS.map(path => <path key={path} d={path} />)}
    </svg>
  );
};

export default BrainIcon;
