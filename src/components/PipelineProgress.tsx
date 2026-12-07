import { useEffect, useState } from 'react';
import { Check, Circle, Loader2 } from 'lucide-react';
import { motion } from 'motion/react';
import type { PipelineProgressState, PipelineStage } from '../types/document';

interface PipelineProgressProps {
  progress: PipelineProgressState;
}

interface StageDescriptor {
  id: Exclude<PipelineStage, 'complete'>;
  label: string;
  detail: string;
}

const STAGES: StageDescriptor[] = [
  {
    id: 'drafting',
    label: 'Drafting content',
    detail: 'Planning chapter structure and writing domain-grounded body sections',
  },
  {
    id: 'humanizing',
    label: 'Humanizing text',
    detail: 'Removing AI clichés, varying sentence cadence, and polishing voice',
  },
  {
    id: 'cover',
    label: 'Designing cover',
    detail: 'Creating cover artwork and inline technical figures at print resolution',
  },
  {
    id: 'compiling',
    label: 'Compiling file',
    detail: 'Typesetting cover page, headings, and body into your export file',
  },
];

const STAGE_ORDER: Record<PipelineStage, number> = {
  drafting: 0,
  humanizing: 1,
  cover: 2,
  compiling: 3,
  complete: 4,
};

const STAGE_PERCENT: Record<PipelineStage, number> = {
  drafting: 22,
  humanizing: 52,
  cover: 76,
  compiling: 92,
  complete: 100,
};

function formatElapsed(seconds: number): string {
  const mins = Math.floor(seconds / 60);
  const secs = seconds % 60;
  return `${mins}:${secs.toString().padStart(2, '0')}`;
}

export function PipelineProgress({ progress }: PipelineProgressProps) {
  const currentIndex = STAGE_ORDER[progress.stage] ?? 0;
  const percent = STAGE_PERCENT[progress.stage] ?? 20;
  const [elapsedSeconds, setElapsedSeconds] = useState(0);

  useEffect(() => {
    const timer = setInterval(() => {
      setElapsedSeconds((prev) => prev + 1);
    }, 1000);
    return () => clearInterval(timer);
  }, []);

  return (
    <motion.div
      initial={{ opacity: 0, y: 6 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.18, ease: [0.16, 1, 0.3, 1] }}
      className="bg-white border border-slate-200 rounded-xl p-6 lg:p-8 flex flex-col gap-6"
    >
      <div className="border-b border-slate-100 pb-4">
        <div className="flex items-center justify-between gap-4 mb-1">
          <p className="text-xs font-medium text-blue-600">Active Generation</p>
          <span className="font-mono text-xs tabular-nums text-slate-400">
            {formatElapsed(elapsedSeconds)}
          </span>
        </div>
        <h3 className="font-serif text-xl font-semibold text-slate-900">
          Preparing your document
        </h3>
        <p className="mt-1 text-sm text-slate-600">{progress.message}</p>

        <div className="mt-4 h-1 w-full overflow-hidden rounded-full bg-slate-100">
          <div
            className="h-full bg-blue-600 transition-all duration-500 ease-out"
            style={{ width: `${percent}%` }}
          />
        </div>
      </div>

      <ol className="flex flex-col divide-y divide-slate-100">
        {STAGES.map((step, index) => {
          const isDone = index < currentIndex;
          const isCurrent = index === currentIndex;

          return (
            <li key={step.id} className="flex items-start gap-4 py-4 first:pt-1 last:pb-1">
              <div className="mt-0.5 shrink-0">
                {isDone ? (
                  <span className="flex h-6 w-6 items-center justify-center rounded-full bg-slate-900 text-white">
                    <Check className="h-3.5 w-3.5" aria-hidden="true" />
                  </span>
                ) : isCurrent ? (
                  <span className="flex h-6 w-6 items-center justify-center rounded-full bg-blue-50 text-blue-600 border border-blue-200">
                    <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                  </span>
                ) : (
                  <span className="flex h-6 w-6 items-center justify-center rounded-full bg-slate-50 text-slate-300 border border-slate-200">
                    <Circle className="h-2.5 w-2.5 fill-current" aria-hidden="true" />
                  </span>
                )}
              </div>

              <div className="flex-1 min-w-0">
                <div className="flex items-center justify-between gap-3">
                  <span
                    className={`text-sm font-semibold ${
                      isCurrent ? 'text-slate-900' : isDone ? 'text-slate-800' : 'text-slate-400'
                    }`}
                  >
                    {step.label}
                  </span>
                  <span
                    className={`text-xs font-medium tabular-nums shrink-0 ${
                      isDone
                        ? 'text-slate-700'
                        : isCurrent
                        ? 'text-blue-600'
                        : 'text-slate-400'
                    }`}
                  >
                    {isDone ? 'Complete' : isCurrent ? 'In progress' : 'Queued'}
                  </span>
                </div>
                <p
                  className={`mt-0.5 text-xs leading-relaxed ${
                    isCurrent ? 'text-slate-600' : isDone ? 'text-slate-500' : 'text-slate-400'
                  }`}
                >
                  {step.detail}
                </p>
              </div>
            </li>
          );
        })}
      </ol>
    </motion.div>
  );
}
