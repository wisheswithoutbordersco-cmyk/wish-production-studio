import { useState, lazy, Suspense } from "react";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  Loader2,
  CreditCard,
  BookOpen,
  Palette,
  Wand2,
  Brain,
  Gamepad2,
  TreePine,
  Heart,
  Layers,
  FileText,
  Copy,
  Library,
  Zap,
  ListOrdered,
  Sparkles,
} from "lucide-react";

// Lazy load all generator components
const CardGenerator = lazy(() => import("./CardGenerator"));
const WorkbookGenerator = lazy(() => import("./WorkbookGenerator"));
const ColoringBookGenerator = lazy(() => import("./ColoringBookGenerator"));
const EnhanceTools = lazy(() => import("./EnhanceTools"));
const BrainTrainingGenerator = lazy(() => import("./BrainTrainingGenerator"));
const CulturalGameGenerator = lazy(() => import("./CulturalGameGenerator"));
const OutdoorLearningGenerator = lazy(
  () => import("./OutdoorLearningGenerator")
);
const TherapeuticActivityGenerator = lazy(
  () => import("./TherapeuticActivityGenerator")
);
const FlashcardGenerator = lazy(() => import("./FlashcardGenerator"));
const WorksheetGenerator = lazy(() => import("./WorksheetGenerator"));
const BatchVariantGenerator = lazy(() => import("./BatchVariantGenerator"));
const QuickCreateGenerator = lazy(() => import("./QuickCreateGenerator"));
const BookModeGenerator = lazy(() => import("./BookModeGenerator"));
const MakeupMapGenerator = lazy(() => import("./MakeupMapGenerator"));
const NailModeGenerator = lazy(() => import("./NailModeGenerator"));
const ProductLibrary = lazy(() => import("./ProductLibrary"));

function TabLoading() {
  return (
    <div className="flex items-center justify-center h-64">
      <Loader2 className="h-8 w-8 animate-spin text-primary" />
    </div>
  );
}

const TAB_CONFIG = [
  { id: "quick-create", label: "Quick Create", icon: Zap },
  { id: "book-mode", label: "Book Mode", icon: ListOrdered },
  { id: "makeup-map", label: "Makeup Map", icon: Layers },
  { id: "nail-mode", label: "Nail Mode", icon: Sparkles },
  { id: "cards", label: "Cards", icon: CreditCard },
  { id: "workbooks", label: "Workbooks", icon: BookOpen },
  { id: "coloring", label: "Coloring", icon: Palette },
  { id: "enhance", label: "Enhance", icon: Wand2 },
  { id: "brain-training", label: "Brain Training", icon: Brain },
  { id: "cultural-games", label: "Cultural Games", icon: Gamepad2 },
  { id: "outdoor", label: "Outdoor", icon: TreePine },
  { id: "therapeutic", label: "Therapeutic", icon: Heart },
  { id: "flashcards", label: "Flashcards", icon: Layers },
  { id: "worksheets", label: "Worksheets", icon: FileText },
  { id: "batch", label: "Batch", icon: Copy },
  { id: "library", label: "Library", icon: Library },
];

const VISIBLE_TAB_CONFIG = TAB_CONFIG.filter(tab =>
  ["quick-create", "book-mode", "makeup-map", "nail-mode"].includes(tab.id)
);

export default function Home() {
  const [activeTab, setActiveTab] = useState("quick-create");

  return (
    <div className="studio-shell min-h-screen text-foreground">
      {/* Header */}
      <header className="studio-header sticky top-0 z-50">
        <div className="container py-3 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="studio-logo flex h-9 w-9 items-center justify-center rounded-xl">
              <Wand2 className="h-4 w-4 text-primary drop-shadow-[0_0_8px_rgba(123,140,255,0.25)]" />
            </div>
            <div>
              <h1 className="text-base font-semibold tracking-[-0.025em] text-foreground leading-tight">
                Production Studio
              </h1>
              <p className="text-[11px] text-muted-foreground">
                Wishes Without Borders Co
              </p>
            </div>
          </div>
        </div>
      </header>

      {/* Main Content */}
      <main className="container py-7 lg:py-9">
        <Tabs value={activeTab} onValueChange={setActiveTab}>
          <TabsList className="studio-tabs mb-7 grid h-auto w-full grid-cols-4 gap-2 rounded-xl p-2">
            {VISIBLE_TAB_CONFIG.map(tab => (
              <TabsTrigger
                key={tab.id}
                value={tab.id}
                aria-label={tab.label}
                className="studio-tab flex min-h-[4.75rem] flex-col items-center justify-center gap-1 rounded-xl px-1.5 py-2 text-center text-[11px] font-medium leading-tight transition-all duration-200 sm:min-h-20 sm:gap-1.5 sm:text-xs"
              >
                <tab.icon className="h-5 w-5 shrink-0" />
                <span className="max-w-full whitespace-normal">
                  {tab.label}
                </span>
              </TabsTrigger>
            ))}
          </TabsList>

          {/* Quick Create */}
          <TabsContent value="quick-create">
            <Suspense fallback={<TabLoading />}>
              <QuickCreateGenerator />
            </Suspense>
          </TabsContent>

          <TabsContent value="book-mode">
            <Suspense fallback={<TabLoading />}>
              <BookModeGenerator />
            </Suspense>
          </TabsContent>

          <TabsContent value="makeup-map">
            <Suspense fallback={<TabLoading />}>
              <MakeupMapGenerator />
            </Suspense>
          </TabsContent>

          <TabsContent value="nail-mode">
            <Suspense fallback={<TabLoading />}>
              <NailModeGenerator />
            </Suspense>
          </TabsContent>

          {/* Original 4 Tabs */}
          <TabsContent value="cards">
            <Suspense fallback={<TabLoading />}>
              <CardGenerator />
            </Suspense>
          </TabsContent>
          <TabsContent value="workbooks">
            <Suspense fallback={<TabLoading />}>
              <WorkbookGenerator />
            </Suspense>
          </TabsContent>
          <TabsContent value="coloring">
            <Suspense fallback={<TabLoading />}>
              <ColoringBookGenerator />
            </Suspense>
          </TabsContent>
          <TabsContent value="enhance">
            <Suspense fallback={<TabLoading />}>
              <EnhanceTools />
            </Suspense>
          </TabsContent>

          {/* New 8 Tabs */}
          <TabsContent value="brain-training">
            <Suspense fallback={<TabLoading />}>
              <BrainTrainingGenerator />
            </Suspense>
          </TabsContent>
          <TabsContent value="cultural-games">
            <Suspense fallback={<TabLoading />}>
              <CulturalGameGenerator />
            </Suspense>
          </TabsContent>
          <TabsContent value="outdoor">
            <Suspense fallback={<TabLoading />}>
              <OutdoorLearningGenerator />
            </Suspense>
          </TabsContent>
          <TabsContent value="therapeutic">
            <Suspense fallback={<TabLoading />}>
              <TherapeuticActivityGenerator />
            </Suspense>
          </TabsContent>
          <TabsContent value="flashcards">
            <Suspense fallback={<TabLoading />}>
              <FlashcardGenerator />
            </Suspense>
          </TabsContent>
          <TabsContent value="worksheets">
            <Suspense fallback={<TabLoading />}>
              <WorksheetGenerator />
            </Suspense>
          </TabsContent>
          <TabsContent value="batch">
            <Suspense fallback={<TabLoading />}>
              <BatchVariantGenerator />
            </Suspense>
          </TabsContent>
          <TabsContent value="library">
            <Suspense fallback={<TabLoading />}>
              <ProductLibrary />
            </Suspense>
          </TabsContent>
        </Tabs>
      </main>
    </div>
  );
}
