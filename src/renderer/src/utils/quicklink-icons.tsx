/**
 * Quick link icons. Stored values are Raycast icon names (from the picker or a
 * Raycast import); they render as Phosphor glyphs through a precomputed table.
 * Names without a matching glyph render as a question mark.
 */
import React from 'react';
import { Link2 } from 'lucide-react';
import {
  Airplane, AirplaneLanding, AirplaneTakeoff, Alarm, AlignCenterHorizontal, AlignCenterVertical, AlignLeft,
  AlignRight, AmazonLogo, Anchor, AppStoreLogo, AppWindow, ArchiveBoxIcon as ArchiveBox, ArrowArcLeft, ArrowBendDownLeft,
  ArrowBendLeftUp, ArrowCircleDown, ArrowCircleLeft, ArrowCircleRight, ArrowCircleUp, ArrowClockwise,
  ArrowCounterClockwise, ArrowDown, ArrowLeft, ArrowRight, ArrowUp, ArrowsDownUp, ArrowsInSimple, ArrowsOutSimple,
  At, Bank, Barcode, Bathtub, BatteryCharging, BatteryVerticalEmpty, Bell, BellSlash, Binoculars, Bird, Bluetooth,
  Boat, Book, BookOpenText, Bookmark, BowlSteam, Broadcast, Bug, Building, Calculator, Calendar, CalendarBlank,
  Camera, Car, CellSignalFull, ChartBar, ChartLine, ChartPie, Check, CheckCircle, Circle, CircleWavyCheckIcon as CircleWavyCheck,
  Clipboard, Clock, Cloud, CloudLightning, CloudRain, CloudSnow, CloudSun, Code, CodeBlock, Coin, Coins, Command,
  Compass, Copy, Cpu, CreditCard, Cricket, Crop, Crown, CursorText, Desktop, DeviceMobile, DeviceMobileSpeaker,
  Devices, DiceOne, Dna, DotsNine, Download, Drop, Eject, Envelope, Eraser, ExclamationMark, Eye, EyeSlash,
  Eyedropper, FastForward, FilmStrip, Fingerprint, FirstAid, FirstAidKit, Flag, Folder, Football, Footprints,
  GameController, Gauge, Gear, GenderFemale, GenderMale, Gift, Globe, Hammer, HardDrive, Hash, Headphones, Heart,
  Heartbeat, Hourglass, House, Image, Info, Key, Keyboard, Leaf, Lightbulb, LightbulbFilament, Link, LinkSimple,
  List, Lock, LockOpen, MagnifyingGlass, MapPin, MaskHappy, MaskSad, Megaphone, Microphone, Minus, MinusCircle,
  Monitor, Moon, MoonStars, Mouse, MusicNote, Network, NumberCircleZero, PaintBrush, Paperclip, Paragraph, Pause,
  PawPrint, Pencil, Person, PersonSimpleBike, Phone, Pill, Play, Plug, Plus, PlusCircle, PlusMinus, PlusSquare,
  Power, PuzzlePiece, Question, QuestionMark, Receipt, Repeat, Rewind, Rocket, Rows, RowsPlusTop, Rss, Ruler,
  Shield, ShoppingCart, Shuffle, Sidebar, SidebarSimple, SneakerMove, Snowflake, SoccerBall, Sparkle, SpeakerHifi,
  SpeakerHigh, SpeakerLow, SpeakerSlash, Square, Star, Stop, Sun, Syringe, Tag, Target, TennisBall, Terminal,
  TextAa, TextUnderline, Thermometer, ThumbsDown, ThumbsUp, Ticket, Timer, TipJar, Train, Trash, Tray, Tree, Trophy,
  Umbrella, Upload, User, UserPlus, UserSwitch, Users, Video, VideoCamera, Wallet, Warning, Watch, Waveform,
  WifiHigh, Wind, Wrench, X, XCircle,
  type Icon,
} from '@phosphor-icons/react';

const PHOSPHOR: Record<string, Icon> = {
  Airplane, AirplaneLanding, AirplaneTakeoff, Alarm, AlignCenterHorizontal, AlignCenterVertical, AlignLeft,
  AlignRight, AmazonLogo, Anchor, AppStoreLogo, AppWindow, ArchiveBox, ArrowArcLeft, ArrowBendDownLeft,
  ArrowBendLeftUp, ArrowCircleDown, ArrowCircleLeft, ArrowCircleRight, ArrowCircleUp, ArrowClockwise,
  ArrowCounterClockwise, ArrowDown, ArrowLeft, ArrowRight, ArrowUp, ArrowsDownUp, ArrowsInSimple, ArrowsOutSimple,
  At, Bank, Barcode, Bathtub, BatteryCharging, BatteryVerticalEmpty, Bell, BellSlash, Binoculars, Bird, Bluetooth,
  Boat, Book, BookOpenText, Bookmark, BowlSteam, Broadcast, Bug, Building, Calculator, Calendar, CalendarBlank,
  Camera, Car, CellSignalFull, ChartBar, ChartLine, ChartPie, Check, CheckCircle, Circle, CircleWavyCheck,
  Clipboard, Clock, Cloud, CloudLightning, CloudRain, CloudSnow, CloudSun, Code, CodeBlock, Coin, Coins, Command,
  Compass, Copy, Cpu, CreditCard, Cricket, Crop, Crown, CursorText, Desktop, DeviceMobile, DeviceMobileSpeaker,
  Devices, DiceOne, Dna, DotsNine, Download, Drop, Eject, Envelope, Eraser, ExclamationMark, Eye, EyeSlash,
  Eyedropper, FastForward, FilmStrip, Fingerprint, FirstAid, FirstAidKit, Flag, Folder, Football, Footprints,
  GameController, Gauge, Gear, GenderFemale, GenderMale, Gift, Globe, Hammer, HardDrive, Hash, Headphones, Heart,
  Heartbeat, Hourglass, House, Image, Info, Key, Keyboard, Leaf, Lightbulb, LightbulbFilament, Link, LinkSimple,
  List, Lock, LockOpen, MagnifyingGlass, MapPin, MaskHappy, MaskSad, Megaphone, Microphone, Minus, MinusCircle,
  Monitor, Moon, MoonStars, Mouse, MusicNote, Network, NumberCircleZero, PaintBrush, Paperclip, Paragraph, Pause,
  PawPrint, Pencil, Person, PersonSimpleBike, Phone, Pill, Play, Plug, Plus, PlusCircle, PlusMinus, PlusSquare,
  Power, PuzzlePiece, Question, QuestionMark, Receipt, Repeat, Rewind, Rocket, Rows, RowsPlusTop, Rss, Ruler,
  Shield, ShoppingCart, Shuffle, Sidebar, SidebarSimple, SneakerMove, Snowflake, SoccerBall, Sparkle, SpeakerHifi,
  SpeakerHigh, SpeakerLow, SpeakerSlash, Square, Star, Stop, Sun, Syringe, Tag, Target, TennisBall, Terminal,
  TextAa, TextUnderline, Thermometer, ThumbsDown, ThumbsUp, Ticket, Timer, TipJar, Train, Trash, Tray, Tree, Trophy,
  Umbrella, Upload, User, UserPlus, UserSwitch, Users, Video, VideoCamera, Wallet, Warning, Watch, Waveform,
  WifiHigh, Wind, Wrench, X, XCircle,
};

// "Raycast[=Phosphor][!]": Phosphor name when it differs; "!" for the filled weight.
const TABLE = `
AddPerson=UserPlus Airplane AirplaneFilled=Airplane! AirplaneLanding AirplaneTakeoff Alarm AlarmRinging=Alarm
AlignCentre=AlignCenterHorizontal AlignLeft AlignRight AmericanFootball=Football Anchor AppWindow
AppWindowGrid2x2=RowsPlusTop AppWindowGrid3x3=DotsNine AppWindowList=Rows AppWindowSidebarLeft=SidebarSimple
AppWindowSidebarRight=SidebarSimple ArrowClockwise ArrowCounterClockwise ArrowDown ArrowDownCircle=ArrowCircleDown
ArrowDownCircleFilled=ArrowCircleDown! ArrowLeft ArrowLeftCircle=ArrowCircleLeft
ArrowLeftCircleFilled=ArrowCircleLeft! ArrowNe=ArrowArcLeft ArrowRight ArrowRightCircle=ArrowCircleRight
ArrowRightCircleFilled=ArrowCircleRight! ArrowUp ArrowUpCircle=ArrowCircleUp ArrowUpCircleFilled=ArrowCircleUp!
ArrowsContract=ArrowsInSimple ArrowsExpand=ArrowsOutSimple AtSymbol=At BandAid=FirstAid BankNote=Bank
BarChart=ChartBar BarCode=Barcode BathTub=Bathtub Battery=BatteryCharging BatteryCharging
BatteryDisabled=BatteryVerticalEmpty Bell BellDisabled=BellSlash Bike=PersonSimpleBike Binoculars Bird
BlankDocument=CalendarBlank Bluetooth Boat Book Bookmark Box=ArchiveBox Brush=PaintBrush Bug Building BullsEye=Target
BullsEyeMissed=Target Calculator Calendar Camera Car Cart=ShoppingCart Center=AlignCenterHorizontal Check CheckCircle
CheckList=Check CheckRosette=CircleWavyCheck Checkmark=Check ChessPiece=PuzzlePiece ChevronDown=ArrowCircleDown
ChevronDownSmall=ArrowBendDownLeft ChevronLeft=AlignLeft ChevronLeftSmall=AlignLeft ChevronRight=AlignRight
ChevronRightSmall=AlignRight ChevronUp=ArrowCircleUp ChevronUpDown=ArrowsDownUp ChevronUpSmall=ArrowBendLeftUp Circle
CircleDisabled=Circle CircleEllipsis=Circle CircleFilled=Circle! CircleProgress=Circle CircleProgress100=Circle
CircleProgress25=Circle CircleProgress50=Circle CircleProgress75=Circle Clipboard Clock Cloud CloudLightning CloudRain
CloudSnow CloudSun Code CodeBlock Cog=Gear Coin Coins CommandSymbol=Command Compass ComputerChip=Cpu
CopyClipboard=Copy CreditCard CricketBall=Cricket Crop Crown Desktop Devices Dna Dot=Circle! Download Droplets=Drop
Eject EllipsisVertical=AlignCenterVertical EmojiSad=MaskSad Envelope Eraser ExclamationMark
Exclamationmark=ExclamationMark Eye EyeDisabled=EyeSlash EyeDropper=Eyedropper Female=GenderFemale FilmStrip
Fingerprint Flag Folder Footprints Forward=FastForward ForwardFilled=FastForward! FountainTip=TipJar
FullSignal=CellSignalFull GameController Gauge Gear Geopin=MapPin Gift Globe Hammer HardDrive Hashtag=Hash Headphones
Heart HeartDisabled=Heart Heartbeat Hourglass House Image Info Key Keyboard Leaf LightBulb=Lightbulb
LightBulbOff=LightbulbFilament LineChart=ChartLine Link List Livestream=Broadcast LivestreamDisabled=Broadcast Lock
LockDisabled=Lock LockUnlocked=LockOpen MagnifyingGlass Male=GenderMale Map=MapPin Mask=MaskHappy
MedicalSupport=FirstAidKit Megaphone MemoryChip=Cpu MemoryStick=Cpu Microphone MicrophoneDisabled=Phone Minus
MinusCircle MinusCircleFilled=MinusCircle! Mobile=DeviceMobile Monitor Moon MoonDown=Moon MoonUp=Moon
Moonrise=MoonStars Mouse Move=SneakerMove MugSteam=BowlSteam Music=MusicNote Network NewFolder=Folder
Number00=NumberCircleZero NumberList=List Paperclip Paragraph Pause PauseFilled=Pause! Pencil Person PersonCircle=User
PersonLines=User Phone PhoneRinging=Phone PieChart=ChartPie Pill Pin=MapPin PinDisabled=MapPin Play PlayFilled=Play!
Plug Plus PlusCircle PlusCircleFilled=PlusCircle! PlusMinusDivideMultiply=PlusMinus PlusSquare PlusTopRightSquare=Stop
Power Print=PawPrint QuestionMark QuestionMarkCircle=Question Quicklink=LinkSimple QuoteBlock=Lock
RaycastLogoNeg=AmazonLogo RaycastLogoPos=AmazonLogo Receipt RemovePerson=User Repeat ReplaceOne=DiceOne Rewind
RewindFilled=Rewind! Rocket RotateAntiClockwise=Lock RotateClockwise=Lock Rss Ruler Shield ShortParagraph=Paragraph
Shuffle Sidebar Snowflake SoccerBall Speaker=SpeakerHifi SpeakerDown=ArrowCircleDown SpeakerHigh SpeakerLow
SpeakerOff=DeviceMobileSpeaker SpeakerOn=DeviceMobileSpeaker SpeakerUp=ArrowCircleUp SquareEllipsis=Square Star
StarCircle=Star StarDisabled=Star Stars=Star Stop StopFilled=Stop! Stopwatch=Timer Store=AppStoreLogo Sun
Switch=UserSwitch Syringe Tag Temperature=Thermometer TennisBall Terminal Text=TextAa TextCursor=CursorText
TextInput=BookOpenText TextSelection=BookOpenText ThumbsDown ThumbsDownFilled=ThumbsDown! ThumbsUp
ThumbsUpFilled=ThumbsUp! Ticket Train Trash Tray Tree Trophy TwoPeople=Users Umbrella Underline=TextUnderline Upload
Video VideoDisabled=VideoCamera Wallet Wand=Sparkle Warning Waveform Wifi=WifiHigh WifiDisabled=WifiHigh Wind
Window=AppWindow WrenchScrewdriver=Wrench WristWatch=Watch XMarkCircle=XCircle XMarkCircleFilled=XCircle!
XMarkCircleHalfDash=XCircle XMarkTopRightSquare=X Xmark=X TwoArrowsClockwise=Lock EyeSlash SpeakerArrowDown=ArrowDown
SpeakerArrowUp=ArrowUp SpeakerSlash TextDocument=BookOpenText XmarkCircle=XCircle
`;

export const QUICK_LINK_DEFAULT_ICON = 'default';
const normalize = (value: string) => String(value || '').trim().toLowerCase().replace(/[^a-z0-9]/g, '');
const ICONS = new Map<string, { name: string; glyph: string; fill: boolean }>();
for (const token of TABLE.split(/\s+/).filter(Boolean)) {
  const [, name, glyph, fill] = token.match(/^(\w+)(?:=(\w+))?(!)?$/)!;
  ICONS.set(normalize(name), { name, glyph: glyph || name, fill: !!fill });
}
// Legacy values from older quick links.
const ALIASES: Record<string, string> = { link: 'Link', globe: 'Globe', search: 'MagnifyingGlass', bolt: 'Bolt' };

const label = (name: string) => name.replace(/([a-z0-9])([A-Z])/g, '$1 $2');
const KEYWORDS: Array<[RegExp, string]> = [
  [/magnifying|search/, 'search find lookup'], [/globe/, 'web internet browser'], [/link/, 'url hyperlink'], [/bolt/, 'flash lightning'],
  [/trash/, 'delete remove'], [/gear|cog/, 'settings preferences'], [/house/, 'home'], [/mail|envelope/, 'email'], [/terminal/, 'shell console'],
];

export type QuickLinkIconOption = { value: string; label: string; searchText: string };
export const QUICK_LINK_ICON_OPTIONS: QuickLinkIconOption[] = [
  { value: QUICK_LINK_DEFAULT_ICON, label: 'Default App Icon', searchText: 'default app icon browser' },
  ...[...ICONS.values()].map(({ name }) => ({
    value: name,
    label: label(name),
    searchText: `${label(name)} ${name} ${normalize(name)} ${KEYWORDS.filter(([re]) => re.test(normalize(name))).map(([, words]) => words).join(' ')}`.toLowerCase(),
  })).sort((a, b) => a.label.localeCompare(b.label)),
];

export function normalizeQuickLinkIconValue(value: unknown): string {
  const raw = String(value || '').trim();
  if (!raw || raw.toLowerCase() === QUICK_LINK_DEFAULT_ICON) return QUICK_LINK_DEFAULT_ICON;
  return ALIASES[raw.toLowerCase()] || ICONS.get(normalize(raw))?.name || raw.slice(0, 80);
}

export const getQuickLinkIconOption = (value: unknown) => QUICK_LINK_ICON_OPTIONS.find((option) => option.value === normalizeQuickLinkIconValue(value));
export const getQuickLinkIconLabel = (value: unknown) => getQuickLinkIconOption(value)?.label || label(String(value || '')) || 'Custom Icon';

export function renderQuickLinkIconGlyph(value: unknown, className: string): React.ReactNode {
  const normalized = normalizeQuickLinkIconValue(value);
  if (normalized === QUICK_LINK_DEFAULT_ICON) return <Link2 className={className} strokeWidth={1.9} />;
  // Raycast icon values ("globe-01-16") from imports: match by name.
  const icon = ICONS.get(normalize(normalized)) || ICONS.get(normalize(normalized.replace(/(-0?1)?-16$/, '')));
  const Glyph = PHOSPHOR[icon?.glyph || 'Question'];
  return <Glyph className={className} weight={icon?.fill ? 'fill' : 'regular'} style={{ color: 'rgba(var(--on-surface-rgb), 0.92)' }} />;
}
