import { useStore } from "@nanostores/react";

import { Label } from "@/components/ui/label";
import {
    MENU_ITEM_CLASSNAME,
    SidebarMenuItem,
} from "@/components/ui/sidebar-l";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { weatherLabel } from "@/components/WeatherQuestions";
import { t } from "@/i18n";
import {
    hiderMode,
    isLoading,
    questionModified,
    questions,
    triggerLocalRefresh,
} from "@/lib/context";
import { cn } from "@/lib/utils";
import { formatWeatherValue } from "@/lib/weather";
import type { WeatherQuestion } from "@/maps/schema";

import { QuestionCard } from "./base";

export const WeatherQuestionComponent = ({
    data,
    questionKey,
    sub,
    className,
}: {
    data: WeatherQuestion;
    questionKey: number;
    sub?: string;
    className?: string;
}) => {
    useStore(triggerLocalRefresh);
    const $hiderMode = useStore(hiderMode);
    const $questions = useStore(questions);
    const $isLoading = useStore(isLoading);
    const label = `${t("Weather")} ${
        $questions
            .filter((q) => q.id === "weather")
            .map((q) => q.key)
            .indexOf(questionKey) + 1
    }`;

    return (
        <QuestionCard
            questionKey={questionKey}
            label={label}
            sub={sub}
            className={className}
            collapsed={data.collapsed}
            setCollapsed={(collapsed) => {
                data.collapsed = collapsed;
            }}
            locked={!data.drag}
            setLocked={(locked) => questionModified((data.drag = !locked))}
            hidden={data.hidden}
            setHidden={(hidden) => questionModified((data.hidden = hidden))}
        >
            <SidebarMenuItem>
                <div className={cn(MENU_ITEM_CLASSNAME, "flex-col gap-1")}>
                    <div className="font-semibold">
                        {weatherLabel(data.metric)}
                    </div>
                    <div className="text-sm text-muted-foreground">
                        {t("Seekers: {value}", {
                            value: formatWeatherValue(data.metric, data.value),
                        })}
                        {!data.grid &&
                            ` · ${t("no snapshot: no zone on the map")}`}
                    </div>
                </div>
            </SidebarMenuItem>
            <div className="flex gap-2 items-center p-2">
                <Label
                    className={cn(
                        "font-semibold text-lg",
                        $isLoading && "text-muted-foreground",
                    )}
                >
                    {t("Result")}
                </Label>
                <ToggleGroup
                    className="grow"
                    type="single"
                    value={data.higher ? "higher" : "lower"}
                    onValueChange={(value: "higher" | "lower") =>
                        value &&
                        questionModified((data.higher = value === "higher"))
                    }
                    disabled={!!$hiderMode || !data.drag || $isLoading}
                >
                    <ToggleGroupItem value="lower">
                        {t("Lower")}
                    </ToggleGroupItem>
                    <ToggleGroupItem value="higher">
                        {t("Higher")}
                    </ToggleGroupItem>
                </ToggleGroup>
            </div>
        </QuestionCard>
    );
};
