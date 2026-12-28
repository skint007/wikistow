// The page bar's pictures (#1508): each action's glyph, by the name it
// gives (`Glyph`), as Lucide's own icon of that name, the one the web draws
// for the same action. Each is imported by its own path, so the app carries
// only these.
import Check from 'lucide-react-native/icons/check';
import CircleCheck from 'lucide-react-native/icons/circle-check';
import Copy from 'lucide-react-native/icons/copy';
import Download from 'lucide-react-native/icons/download';
import ExternalLink from 'lucide-react-native/icons/external-link';
import EyeOff from 'lucide-react-native/icons/eye-off';
import FileText from 'lucide-react-native/icons/file-text';
import Files from 'lucide-react-native/icons/files';
import FolderInput from 'lucide-react-native/icons/folder-input';
import Forward from 'lucide-react-native/icons/forward';
import Globe from 'lucide-react-native/icons/globe';
import List from 'lucide-react-native/icons/list';
import MessageSquare from 'lucide-react-native/icons/message-square';
import PanelRight from 'lucide-react-native/icons/panel-right';
import Pencil from 'lucide-react-native/icons/pencil';
import Puzzle from 'lucide-react-native/icons/puzzle';
import RotateCcwClock from 'lucide-react-native/icons/rotate-ccw-clock';
import Search from 'lucide-react-native/icons/search';
import Share from 'lucide-react-native/icons/share';
import Sparkles from 'lucide-react-native/icons/sparkles';
import Star from 'lucide-react-native/icons/star';
import StarOff from 'lucide-react-native/icons/star-off';
import Trash from 'lucide-react-native/icons/trash';
import Undo2 from 'lucide-react-native/icons/undo-2';
import Unlink from 'lucide-react-native/icons/unlink';
import type { Glyph } from '../page-actions';
import type { LucideIcon } from './icons';

export const GLYPHS: Readonly<Record<Glyph, LucideIcon>> = {
  // The web's History (`History` is this glyph's other name).
  'rotate-ccw-clock': RotateCcwClock,
  // The web's Comments button.
  'message-square': MessageSquare,
  share: Share,
  pencil: Pencil,
  unlink: Unlink,
  check: Check,
  'file-text': FileText,
  'circle-check': CircleCheck,
  'undo-2': Undo2,
  forward: Forward,
  files: Files,
  globe: Globe,
  'eye-off': EyeOff,
  download: Download,
  'external-link': ExternalLink,
  'folder-input': FolderInput,
  copy: Copy,
  // The web's Trash2 (`Trash2` is this glyph's other name).
  trash: Trash,
  sparkles: Sparkles,
  list: List,
  search: Search,
  puzzle: Puzzle,
  'panel-right': PanelRight,
  star: Star,
  'star-off': StarOff,
};
