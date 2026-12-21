import { ArrowUp, MessageCircleQuestion, Square, type LucideIcon } from 'lucide-react';

interface IconProps {
  className?: string;
  size?: number;
}

function icon(Glyph: LucideIcon) {
  return function Icon({ className, size = 20 }: IconProps) {
    return <Glyph className={className} size={size} aria-hidden="true" />;
  };
}

export const AskIcon = icon(MessageCircleQuestion);
export const SendIcon = icon(ArrowUp);
export const StopIcon = icon(Square);
