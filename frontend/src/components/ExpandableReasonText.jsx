import React, { useState } from 'react';
import { shouldCollapseReason } from '../utils/leaveReason';

export default function ExpandableReasonText({
  children,
  rawText = '',
  className = '',
  clampClass = 'line-clamp-4',
  toggleClass = 'text-xs font-bold underline underline-offset-2 mt-1 focus:outline-none',
  expandable = true
}) {
  const [expanded, setExpanded] = useState(false);
  const canToggle = expandable && shouldCollapseReason(rawText);

  return (
    <div className="min-w-0 max-w-full overflow-hidden">
      <p
        className={`whitespace-pre-wrap break-words [overflow-wrap:anywhere] min-w-0 max-w-full ${
          canToggle && !expanded ? clampClass : ''
        } ${className}`}
      >
        {children}
      </p>
      {canToggle && (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            setExpanded((prev) => !prev);
          }}
          className={toggleClass}
        >
          {expanded ? 'Show less' : 'Show more'}
        </button>
      )}
    </div>
  );
}
