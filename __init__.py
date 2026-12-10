from .scene_prompt_tools.nodes import (
    SceneEmptyLatent,
    SceneApplyModel,
    SceneApplyLora,
    ScenePromptCounter,
    ScenePromptGate,
    ScenePromptSetter,
    ScenePromptGetter,
    ScenePromptReverse,
    ScenePromptDelete,
    ScenePromptToText,
    ScenePromptRandomRoute,
    ScenePromptRandomRouteOutput,
    SceneMatrix,
    ScenePath,
    ScenePromptMerge,
    ScenePromptExpand,
    ScenePromptQueue,
    ScenePromptCallback,
    ScenePromptCallbackDiscord,
    ScenePromptCallbackRequest,
    ScenePromptCallbackDesktop,
    SceneSaveImage,
)
from .scene_prompt_tools.llm_node import ScenePromptLLM
from .scene_prompt_tools.switches import ScenePromptMakeSwitch
from .scene_prompt_tools.prompt import ScenePrompt
from .scene_prompt_tools.presets import SceneExpandedMatrix, ScenePresetInput, ScenePresetOutput, ScenePresetReference
from .scene_prompt_tools.routes import define_routes


NODE_CLASS_MAPPINGS = {
    "ScenePrompter": ScenePrompt,
    "ScenePromptLLM": ScenePromptLLM,
    "ScenePromptMakeSwitch": ScenePromptMakeSwitch,
    "SceneMatrix": SceneMatrix,
    "SceneExpandedMatrix": SceneExpandedMatrix,
    "ScenePath": ScenePath,
    "ScenePrompterMerge": ScenePromptMerge,
    "ScenePromptCounter": ScenePromptCounter,
    "ScenePromptGate": ScenePromptGate,
    "ScenePromptSetter": ScenePromptSetter,
    "ScenePromptGetter": ScenePromptGetter,
    "ScenePromptReverse": ScenePromptReverse,
    "ScenePromptDelete": ScenePromptDelete,
    "ScenePromptToText": ScenePromptToText,
    "ScenePromptRandomRoute": ScenePromptRandomRoute,
    "ScenePromptRandomRouteOutput": ScenePromptRandomRouteOutput,
    "ScenePrompterQueue": ScenePromptQueue,
    "ScenePromptCallback": ScenePromptCallback,
    "ScenePromptCallbackDiscord": ScenePromptCallbackDiscord,
    "ScenePromptCallbackRequest": ScenePromptCallbackRequest,
    "ScenePromptCallbackDesktop": ScenePromptCallbackDesktop,
    "SceneEmptyLatent": SceneEmptyLatent,
    "SceneApplyModel": SceneApplyModel,
    "SceneApplyLora": SceneApplyLora,
    "ScenePrompterExpand": ScenePromptExpand,
    "SceneSaveImage": SceneSaveImage,
    "ScenePresetInput": ScenePresetInput,
    "ScenePresetOutput": ScenePresetOutput,
    "ScenePresetReference": ScenePresetReference,
}

NODE_DISPLAY_NAME_MAPPINGS = {
    "ScenePrompter": "Scene Prompt",
    "ScenePromptLLM": "Scene Prompt (LLM)",
    "ScenePromptMakeSwitch": "Scene Prompt Make Switch",
    "SceneMatrix": "Scene Matrix",
    "SceneExpandedMatrix": "Scene Matrix (Expanded)",
    "ScenePath": "Scene Path",
    "ScenePrompterMerge": "Scene Prompt Merge",
    "ScenePromptCounter": "Scene Prompt Count",
    "ScenePromptGate": "Scene Prompt Gate",
    "ScenePromptSetter": "Scene Prompt Setter",
    "ScenePromptGetter": "Scene Prompt Getter",
    "ScenePromptReverse": "Scene Prompt Reverse",
    "ScenePromptDelete": "Scene Prompt Delete",
    "ScenePromptToText": "Scene Prompt To Text",
    "ScenePromptRandomRoute": "Scene Prompt Random Route Input",
    "ScenePromptRandomRouteOutput": "Scene Prompt Random Route Output",
    "ScenePrompterQueue": "Scene Prompt Queue",
    "ScenePromptCallback": "Scene Prompt Callback",
    "ScenePromptCallbackDiscord": "Scene Prompt Callback (Discord)",
    "ScenePromptCallbackRequest": "Scene Prompt Callback (Request)",
    "ScenePromptCallbackDesktop": "Scene Prompt Callback (Desktop)",
    "SceneEmptyLatent": "Scene Empty Latent",
    "SceneApplyModel": "Scene Apply Model",
    "SceneApplyLora": "Scene Apply LoRA",
    "ScenePrompterExpand": "Scene Prompt Expand",
    "SceneSaveImage": "Scene Save Image",
    "ScenePresetInput": "Scene Preset Input",
    "ScenePresetOutput": "Scene Preset Output",
    "ScenePresetReference": "Scene Preset Reference",
}

WEB_DIRECTORY = "./web"

define_routes()

__all__ = ["NODE_CLASS_MAPPINGS", "NODE_DISPLAY_NAME_MAPPINGS", "WEB_DIRECTORY"]
