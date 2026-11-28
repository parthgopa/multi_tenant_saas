import inspect
import time
from typing import Any, Optional

import httpx
from fastmcp import FastMCP
from fastmcp.exceptions import ToolError
from fastmcp.tools import Tool

from auth_rbac import McpAuthError, authorize_tool_call, log_audit_event
from database import COMMERCE_API_URL

# Auth-bootstrap endpoints are excluded from tenant operational MCP tools
EXCLUDED_OPERATION_IDS = {"register_vendor", "login_vendor_user"}

# In-memory catalog of dynamically registered MCP tools (served by /admin/tools)
REGISTERED_TOOLS: list[dict[str, Any]] = []


def _resolve_schema(schema: dict[str, Any], components: dict[str, Any]) -> dict[str, Any]:
    if "$ref" in schema:
        ref_name = schema["$ref"].split("/")[-1]
        return components.get("schemas", {}).get(ref_name, {})
    if "anyOf" in schema:
        for branch in schema["anyOf"]:
            if branch.get("type") != "null":
                return _resolve_schema(branch, components)
    return schema


def _json_type_to_python(schema: dict[str, Any], components: dict[str, Any]) -> Any:
    resolved = _resolve_schema(schema, components)
    t = resolved.get("type")
    if t == "integer":
        return int
    if t == "number":
        return float
    if t == "boolean":
        return bool
    if t == "array":
        return list
    if t == "object":
        return dict
    return str


def _build_tool_handler(
    *,
    tool_name: str,
    http_method: str,
    http_path: str,
    access_level: str,
    path_param_names: list[str],
    query_param_names: list[str],
    body_field_names: list[str],
    signature: inspect.Signature,
):
    async def _handler(**kwargs: Any) -> Any:
        start = time.perf_counter()
        vendor_id: Optional[int] = None
        clean_args = {k: v for k, v in kwargs.items() if v is not None}

        try:
            key_record = await authorize_tool_call(access_level)
            vendor_id = key_record.vendor_id
        except McpAuthError as exc:
            latency_ms = int((time.perf_counter() - start) * 1000)
            await log_audit_event(
                vendor_id=exc.vendor_id,
                tool_name=tool_name,
                access_level=access_level,
                arguments=clean_args,
                status="denied",
                latency_ms=latency_ms,
                error_message=str(exc),
            )
            raise ToolError(str(exc)) from exc

        # Build downstream URL, query params, and JSON body
        resolved_path = http_path
        for pname in path_param_names:
            if pname in clean_args:
                resolved_path = resolved_path.replace(f"{{{pname}}}", str(clean_args[pname]))

        query_params = {k: clean_args[k] for k in query_param_names if k in clean_args}
        json_body = {k: clean_args[k] for k in body_field_names if k in clean_args}

        url = f"{COMMERCE_API_URL}{resolved_path}"
        headers = {"X-Vendor-ID": str(vendor_id)}

        try:
            async with httpx.AsyncClient(timeout=15.0) as client:
                resp = await client.request(
                    method=http_method,
                    url=url,
                    params=query_params or None,
                    json=json_body if body_field_names else None,
                    headers=headers,
                )

            latency_ms = int((time.perf_counter() - start) * 1000)

            if resp.status_code >= 400:
                detail = resp.text
                try:
                    detail = resp.json().get("detail", resp.text)
                except Exception:
                    pass
                await log_audit_event(
                    vendor_id=vendor_id,
                    tool_name=tool_name,
                    access_level=access_level,
                    arguments=clean_args,
                    status="error",
                    latency_ms=latency_ms,
                    error_message=f"HTTP {resp.status_code}: {detail}",
                )
                raise ToolError(f"Commerce API error ({resp.status_code}): {detail}")

            data = resp.json()
            await log_audit_event(
                vendor_id=vendor_id,
                tool_name=tool_name,
                access_level=access_level,
                arguments=clean_args,
                status="success",
                latency_ms=latency_ms,
            )
            return data

        except ToolError:
            raise
        except Exception as exc:
            latency_ms = int((time.perf_counter() - start) * 1000)
            await log_audit_event(
                vendor_id=vendor_id,
                tool_name=tool_name,
                access_level=access_level,
                arguments=clean_args,
                status="error",
                latency_ms=latency_ms,
                error_message=str(exc),
            )
            raise ToolError(f"Downstream request failed: {exc}") from exc

    _handler.__name__ = tool_name
    _handler.__signature__ = signature
    _handler.__annotations__ = {
        **{p.name: p.annotation for p in signature.parameters.values()},
        "return": Any,
    }
    return _handler


async def load_openapi_tools(mcp: FastMCP) -> list[dict[str, Any]]:
    """Fetch /openapi.json from commerce_api and dynamically register MCP tools."""
    openapi_url = f"{COMMERCE_API_URL}/openapi.json"
    async with httpx.AsyncClient(timeout=10.0) as client:
        response = await client.get(openapi_url)
        response.raise_for_status()
        spec = response.json()

    components = spec.get("components", {})
    paths = spec.get("paths", {})
    REGISTERED_TOOLS.clear()

    for http_path, path_item in paths.items():
        # Exclude public storefront/customer routes from vendor MCP tools
        if http_path.startswith("/api/store/"):
            continue
        for method_lower, operation in path_item.items():
            if method_lower not in ("get", "post", "put", "patch", "delete"):
                continue

            operation_id = operation.get("operationId") or f"{method_lower}_{http_path.strip('/').replace('/', '_')}"
            if operation_id in EXCLUDED_OPERATION_IDS:
                continue

            http_method = method_lower.upper()
            access_level = "read" if http_method == "GET" else "write"
            summary = operation.get("summary", "")
            description = operation.get("description", "")
            tags = set(operation.get("tags", [])) | {access_level}

            params_required: list[inspect.Parameter] = []
            params_optional: list[inspect.Parameter] = []
            path_param_names: list[str] = []
            query_param_names: list[str] = []
            body_field_names: list[str] = []
            param_docs: list[str] = []

            # 1. Path & Query parameters (skip X-Vendor-ID header — injected by gateway)
            for param in operation.get("parameters", []):
                p_in = param.get("in")
                p_name = param.get("name")
                if p_in == "header" or not p_name:
                    continue

                p_schema = param.get("schema", {})
                p_type = _json_type_to_python(p_schema, components)
                p_required = param.get("required", False)
                p_desc = param.get("description", "")

                if p_in == "path":
                    path_param_names.append(p_name)
                elif p_in == "query":
                    query_param_names.append(p_name)

                if p_required:
                    params_required.append(
                        inspect.Parameter(
                            p_name,
                            inspect.Parameter.KEYWORD_ONLY,
                            annotation=p_type,
                        )
                    )
                else:
                    default_val = p_schema.get("default", None)
                    params_optional.append(
                        inspect.Parameter(
                            p_name,
                            inspect.Parameter.KEYWORD_ONLY,
                            default=default_val,
                            annotation=Optional[p_type],
                        )
                    )
                if p_desc:
                    param_docs.append(f"- {p_name}: {p_desc}")

            # 2. JSON Request Body fields
            req_body = operation.get("requestBody", {})
            json_content = req_body.get("content", {}).get("application/json", {})
            if json_content and "schema" in json_content:
                body_schema = _resolve_schema(json_content["schema"], components)
                required_fields = set(body_schema.get("required", []))
                for field_name, field_schema in body_schema.get("properties", {}).items():
                    body_field_names.append(field_name)
                    f_type = _json_type_to_python(field_schema, components)
                    f_desc = field_schema.get("description", "")
                    if field_name in required_fields:
                        params_required.append(
                            inspect.Parameter(
                                field_name,
                                inspect.Parameter.KEYWORD_ONLY,
                                annotation=f_type,
                            )
                        )
                    else:
                        default_val = field_schema.get("default", None)
                        params_optional.append(
                            inspect.Parameter(
                                field_name,
                                inspect.Parameter.KEYWORD_ONLY,
                                default=default_val,
                                annotation=Optional[f_type],
                            )
                        )
                    if f_desc:
                        param_docs.append(f"- {field_name}: {f_desc}")

            signature = inspect.Signature(params_required + params_optional)
            full_description = f"[{access_level.upper()}] {summary}\n{description}".strip()
            if param_docs:
                full_description += "\nParameters:\n" + "\n".join(param_docs)

            handler = _build_tool_handler(
                tool_name=operation_id,
                http_method=http_method,
                http_path=http_path,
                access_level=access_level,
                path_param_names=path_param_names,
                query_param_names=query_param_names,
                body_field_names=body_field_names,
                signature=signature,
            )

            tool = Tool.from_function(
                handler,
                name=operation_id,
                description=full_description,
                tags=tags,
                meta={
                    "access_level": access_level,
                    "http_method": http_method,
                    "http_path": http_path,
                },
            )
            mcp.add_tool(tool)

            REGISTERED_TOOLS.append(
                {
                    "name": operation_id,
                    "access_level": access_level,
                    "http_method": http_method,
                    "http_path": http_path,
                    "summary": summary,
                    "parameters": [p.name for p in params_required + params_optional],
                }
            )

    print(f"[MCP Gateway] Dynamically registered {len(REGISTERED_TOOLS)} tools from {openapi_url}")
    return REGISTERED_TOOLS
