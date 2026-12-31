import React from 'react';

/** Newest-first list of a student's status changes, used by the teacher and parent pages. */
export default function PerformanceHistory({ history = [] }) {
    return (
        <ul className="space-y-2 text-left">
            {[...history].reverse().map((entry, index) => (
                <li key={`${entry.at}-${index}`} className="border-l-2 border-slate-200 dark:border-slate-700 pl-3">
                    <p className="text-xs font-bold text-slate-900 dark:text-white capitalize">{entry.status}</p>
                    {entry.remark && <p className="text-xs text-slate-600 dark:text-slate-300 break-words">{entry.remark}</p>}
                    <p className="text-[10px] text-slate-400">
                        {[entry.by, entry.at ? new Date(entry.at).toLocaleDateString('en-GB') : 'Earlier'].filter(Boolean).join(', ')}
                    </p>
                </li>
            ))}
        </ul>
    );
}
