// The icons a user can put on a button, a component or a window, by name.
import {
  IconBell, IconBolt, IconBook, IconBulb, IconCalendar, IconCart, IconChart, IconClock, IconCoffee, IconComponent, IconFlag, IconFlame, IconFolder,
  IconGlobe, IconGraph, IconHeart, IconHome, IconImage, IconLeaf, IconLink, IconMail, IconMusic, IconNewNote, IconNote, IconOutline, IconPalette,
  IconPerson, IconPin, IconPlus, IconRocket, IconSchool, IconScratch, IconSearch, IconSettings, IconSidebar, IconSidebarRight, IconSparkles, IconStar,
  IconTable, IconTask, IconWindow, IconWork
} from '../ui/icons.js';

export const PIECE_ICONS = {
  home: IconHome, note: IconNote, newNote: IconNewNote, scratch: IconScratch, folder: IconFolder, search: IconSearch, task: IconTask, calendar: IconCalendar,
  clock: IconClock, star: IconStar, pin: IconPin, heart: IconHeart, flag: IconFlag, bell: IconBell, bolt: IconBolt, bulb: IconBulb, sparkles: IconSparkles,
  rocket: IconRocket, flame: IconFlame, leaf: IconLeaf, coffee: IconCoffee, book: IconBook, school: IconSchool, work: IconWork, cart: IconCart,
  person: IconPerson, mail: IconMail, music: IconMusic, image: IconImage, globe: IconGlobe, link: IconLink, chart: IconChart, table: IconTable,
  graph: IconGraph, outline: IconOutline, palette: IconPalette, plus: IconPlus, window: IconWindow, component: IconComponent, sidebar: IconSidebar,
  sidebarRight: IconSidebarRight, settings: IconSettings
};

export const pieceIcon = (name, fallback = null) => (Object.hasOwn(PIECE_ICONS, name || '') ? PIECE_ICONS[name] : fallback);
